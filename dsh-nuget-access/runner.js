/**
 * NuGet cache access runner for the official sandbox-local `runnerCommand` seam.
 *
 * The DSH sandbox provider hands this process the full confinement argv it
 * would have passed to bwrap (or its landlock equivalent) and expects the
 * wrapper to execute the caller's command under that confinement. This runner
 * parses the provider profile, adds the user's NuGet cache as a grant, and
 * executes bwrap / landlock-run itself: the bundle is self-contained with no
 * runtime dependencies. As a purely additive compatibility step it chains
 * into dsh-nvrun when that plugin is installed (so GPU device grants survive);
 * nvrun is never required and its absence changes nothing.
 *
 * Provider argv contract (see @deepseek-ai/dsh-sandbox-local):
 *   [...runnerCommand, ...profileArgs, '--', ...command]
 * where profileArgs uses the bwrap dialect: --ro-bind/--bind src dst (equal
 * absolute normalized paths), --dev /dev, --proc /proc, --tmpfs /tmp,
 * --unshare-pid, --die-with-parent.
 *
 * Environment knobs:
 *   DSH_NUGET_PATHS        colon-separated absolute directories; replaces auto-detection
 *   DSH_NUGET_ACCESS       'rw' (default) or 'ro'
 *   DSH_NUGET_RUNNER       'auto' (default), 'bwrap', or 'landlock' (fallback only)
 *   DSH_NUGET_BWRAP        absolute path to the bwrap executable
 *   DSH_NUGET_LANDLOCK_RUN absolute path to the landlock-run initiator
 *   DSH_NUGET_CHAIN_RUNNER absolute path to another runner to chain into
 *
 * Failure contract: wrapper-owned failures print `dsh-nuget-runner: ...` to
 * stderr and exit 125 so DSH classifies them as runner failures instead of
 * command failures. Non-fatal notes use a different prefix so they never
 * match the fatal signature.
 */
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import * as osConstants from 'node:constants';
import { createRequire } from 'node:module';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAILURE_EXIT = 125;
const PROBE_TIMEOUT_MS = 3000;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
const DIAGNOSTIC_PREFIX = 'dsh-nuget-runner:';
const NOTE_PREFIX = 'dsh-nuget-access note:';
const BWRAP_CANDIDATES = [
  '/usr/bin/bwrap',
  '/bin/bwrap',
  '/usr/local/bin/bwrap',
  join(homedir(), '.local/bin/bwrap'),
];
const LANDLOCK_CANDIDATES = [
  join(homedir(), '.local/bin/landlock-run'),
  '/usr/local/bin/landlock-run',
  '/usr/bin/landlock-run',
  '/bin/landlock-run',
];

export class RunnerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RunnerError';
    this.code = code;
  }
}

/** @param {readonly string[]} values @returns {string[]} */
function unique(values) {
  return [...new Set(values)];
}

/**
 * @param {string} message
 * @returns {void}
 */
function diagnostic(message) {
  process.stderr.write(`${DIAGNOSTIC_PREFIX} ${String(message).slice(0, 1500)}\n`);
}

/**
 * @param {string} message
 * @returns {void}
 */
function note(message) {
  process.stderr.write(`${NOTE_PREFIX} ${message}\n`);
}

/**
 * @param {string} value
 * @param {string} code
 * @param {string} detail
 * @returns {void}
 */
function assertAbsolute(value, code, detail) {
  if (!isAbsolute(value) || value !== normalize(value) || (value !== sep && value.endsWith(sep))) {
    throw new RunnerError(code, `${detail}: ${JSON.stringify(value)} is not a normalized absolute path`);
  }
}

/**
 * Parse the provider's bwrap-dialect argv into a reusable profile. Mirrors
 * @deepseek-ai/dsh-nvrun's grammar so extended profiles stay chainable.
 * @param {readonly string[]} argv tokens after the runner command
 * @returns {{ bwrapArgs: string[], command: string[], readOnly: string[], readWrite: string[] }}
 */
function parseProfile(argv) {
  const separator = argv.indexOf('--');
  if (separator < 0) {
    throw new RunnerError('PROFILE_SEPARATOR', 'provider argv is missing the `--` command separator');
  }
  const flags = argv.slice(0, separator);
  const command = argv.slice(separator + 1);
  if (command.length === 0) {
    throw new RunnerError('PROFILE_COMMAND', 'provider argv carries an empty command');
  }
  const readOnly = [];
  const readWrite = [];
  let dev = false;
  let proc = false;
  let pid = false;
  let die = false;
  for (let i = 0; i < flags.length; i += 1) {
    const token = flags[i];
    if (token.length === 0) {
      throw new RunnerError('PROFILE_ARGV', 'provider argv carries an empty token');
    }
    if (token === '--ro-bind' || token === '--bind') {
      const source = flags[i + 1];
      const target = flags[i + 2];
      if (source === undefined || target === undefined) {
        throw new RunnerError('PROFILE_BIND', `${token} is missing its source/target pair`);
      }
      assertAbsolute(source, 'PROFILE_BIND', `${token} source`);
      assertAbsolute(target, 'PROFILE_BIND', `${token} target`);
      if (source !== target) {
        throw new RunnerError(
          'PROFILE_BIND',
          `${token} source and target differ: ${JSON.stringify(source)} != ${JSON.stringify(target)}`,
        );
      }
      (token === '--ro-bind' ? readOnly : readWrite).push(source);
      i += 2;
      continue;
    }
    if (token === '--dev') {
      if (flags[i + 1] !== '/dev') {
        throw new RunnerError('PROFILE_DEV', `--dev must target /dev, got ${JSON.stringify(flags[i + 1])}`);
      }
      dev = true;
      i += 1;
      continue;
    }
    if (token === '--proc') {
      if (flags[i + 1] !== '/proc') {
        throw new RunnerError('PROFILE_PROC', `--proc must target /proc, got ${JSON.stringify(flags[i + 1])}`);
      }
      proc = true;
      i += 1;
      continue;
    }
    if (token === '--tmpfs') {
      if (flags[i + 1] !== '/tmp') {
        throw new RunnerError('PROFILE_TMPFS', `--tmpfs must target /tmp, got ${JSON.stringify(flags[i + 1])}`);
      }
      readWrite.push('/tmp');
      i += 1;
      continue;
    }
    if (token === '--unshare-pid') {
      pid = true;
      continue;
    }
    if (token === '--die-with-parent') {
      die = true;
      continue;
    }
    throw new RunnerError('PROFILE_FLAG', `unsupported provider flag ${JSON.stringify(token)}`);
  }
  if (!dev || !proc || !pid || !die) {
    throw new RunnerError(
      'PROFILE_INCOMPLETE',
      `provider profile must carry --dev, --proc, --unshare-pid, and --die-with-parent (got dev=${dev} proc=${proc} pid=${pid} die=${die})`,
    );
  }
  if (!unique(readOnly).includes('/')) {
    throw new RunnerError('PROFILE_ROOT', 'provider profile must ro-bind the sandbox root /');
  }
  return { bwrapArgs: flags, command, readOnly: unique(readOnly), readWrite: unique(readWrite) };
}

/**
 * Resolve one candidate directory into a realpath'd existing directory, or
 * undefined. Explicit overrides that are unusable produce a non-fatal note.
 * @param {string | undefined} candidate
 * @param {boolean} explicit
 * @returns {string | undefined}
 */
function grantDirectory(candidate, explicit) {
  if (candidate === undefined || candidate.length === 0) return undefined;
  if (!isAbsolute(candidate)) {
    if (explicit) note(`ignoring non-absolute path ${JSON.stringify(candidate)}`);
    return undefined;
  }
  let resolved;
  try {
    resolved = realpathSync(normalize(candidate));
  } catch {
    return undefined;
  }
  try {
    if (!statSync(resolved).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  if (coversSystemPath(resolved)) {
    note(`grant ${JSON.stringify(resolved)} covers system paths; check NUGET_PACKAGES / DSH_NUGET_PATHS configuration`);
  }
  return resolved;
}

const SYSTEM_ROOTS = ['/', '/usr', '/etc', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys'];

/**
 * True when `resolved` is a system root or an ancestor of one (e.g. `/`),
 * which would hand write access to the whole host filesystem.
 * @param {string} resolved
 * @returns {boolean}
 */
function coversSystemPath(resolved) {
  return SYSTEM_ROOTS.some((root) => resolved === root || root.startsWith(`${resolved}/`));
}

/**
 * Auto-detected NuGet cache directories are created when missing so the rw
 * grant covers them on a fresh machine too: inside the sandbox their parent
 * is read-only, so NuGet cannot create them itself on first use. Explicit
 * DSH_NUGET_PATHS entries are never created.
 * @param {string | undefined} candidate
 * @returns {string | undefined}
 */
function ensureGrantDirectory(candidate) {
  if (candidate === undefined || candidate.length === 0) return undefined;
  if (isAbsolute(candidate)) {
    try {
      mkdirSync(candidate, { recursive: true });
    } catch {
      // Uncreatable (permissions, read-only mount): grantDirectory skips it.
    }
  }
  return candidate;
}

/**
 * Directories that hold the user's NuGet cache: the legacy/primary ~/.nuget,
 * the XDG NuGet data directory (~/.local/share/NuGet by default), and
 * NUGET_PACKAGES when set. DSH_NUGET_PATHS replaces auto-detection entirely.
 * Auto-detected directories are created when missing; see ensureGrantDirectory.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
function nugetGrantPaths(env) {
  const override = env.DSH_NUGET_PATHS;
  if (override !== undefined && override.length > 0) {
    return unique(
      override
        .split(':')
        .map((part) => grantDirectory(part, true))
        .filter((value) => value !== undefined),
    );
  }
  const home = homedir();
  const xdg = env.XDG_DATA_HOME;
  const dataHome =
    xdg !== undefined && isAbsolute(xdg) && xdg.length > 0 ? normalize(xdg) : join(home, '.local', 'share');
  return unique(
    [join(home, '.nuget'), join(dataHome, 'NuGet'), env.NUGET_PACKAGES]
      .map((candidate) => grantDirectory(ensureGrantDirectory(candidate), false))
      .filter((value) => value !== undefined),
  );
}

/**
 * Append the NuGet grants to the provider's bwrap args. Later bind wins, so
 * the grants override the root ro-bind without touching policy elsewhere.
 * @param {{ bwrapArgs: string[] }} profile
 * @param {readonly string[]} grants
 * @param {'rw' | 'ro'} access
 * @returns {string[]}
 */
function extendedBwrapArgs(profile, grants, access) {
  const args = [...profile.bwrapArgs];
  for (const grant of grants) {
    args.push(access === 'ro' ? '--ro-bind' : '--bind', grant, grant);
  }
  return args;
}

/**
 * Translate an extended profile into landlock-run initiator args.
 * @param {{ readOnly: string[], readWrite: string[], command: string[] }} profile
 * @param {readonly string[]} grants
 * @param {'rw' | 'ro'} access
 * @returns {string[]}
 */
function landlockArgv(profile, grants, access) {
  const readOnly = unique(['/', ...profile.readOnly]);
  const readWrite = unique(['/dev/null', ...profile.readWrite, ...(access === 'rw' ? grants : [])]);
  const argv = [];
  for (const path of readOnly) argv.push('--ro', path);
  for (const path of readWrite) argv.push('--rw', path);
  argv.push('--', ...profile.command);
  return argv;
}

/**
 * @param {string} path
 * @param {string} root
 * @returns {boolean}
 */
function isInsideWorkspace(path, root) {
  return path === root || path.startsWith(`${root}${sep}`);
}

/**
 * @param {string} name
 * @param {string} candidate
 * @param {string} cwd
 * @param {boolean} [requireExec] require the exec bit; only for exes spawned
 *   directly. Interpreter-spawned scripts (e.g. a chained runner.js launched
 *   via `node`) pass `false` because the exec bit is meaningless for them.
 * @returns {string | undefined} realpath when the candidate is a trusted regular file outside the workspace
 */
function trustedExecutable(name, candidate, cwd, requireExec = false) {
  try {
    const stats = statSync(candidate);
    if (!stats.isFile()) return undefined;
    const resolved = realpathSync(candidate);
    if (isInsideWorkspace(resolved, realpathSync(cwd))) return undefined;
    if (requireExec) {
      try {
        accessSync(resolved, osConstants.X_OK);
      } catch {
        return undefined;
      }
    }
    return resolved;
  } catch {
    return undefined;
  }
}

/**
 * @param {string} name
 * @param {string} envName
 * @param {readonly string[]} candidates
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {string | undefined}
 */
function resolveExecutable(name, envName, candidates, env, cwd) {
  const override = env[envName];
  if (override !== undefined && override.length > 0) {
    const resolved = trustedExecutable(name, override, cwd, true);
    if (resolved === undefined) {
      throw new RunnerError(
        `${name.toUpperCase()}_UNTRUSTED`,
        `${name} override ${JSON.stringify(override)} is not a trusted regular file outside the workspace`,
      );
    }
    return resolved;
  }
  for (const candidate of candidates) {
    const resolved = trustedExecutable(name, candidate, cwd, true);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {Promise<string | undefined>}
 */
async function resolveLandlock(env, cwd) {
  let packaged;
  try {
    const addon = await import('@deepseek-ai/node-addon-system/landlock-run');
    const launcher = addon.launcherPath;
    packaged = typeof launcher === 'function' ? launcher() : undefined;
  } catch {
    packaged = undefined;
  }
  const candidates = [...(typeof packaged === 'string' && packaged.length > 0 ? [packaged] : []), ...LANDLOCK_CANDIDATES];
  return resolveExecutable('landlock-run', 'DSH_NUGET_LANDLOCK_RUN', candidates, env, cwd);
}

/**
 * Resolve dsh-nvrun's runner when installed so GPU device grants survive the
 * NuGet extension. Returns undefined when nvrun is absent or unusable.
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {string | undefined}
 */
function resolveChainedRunner(env, cwd) {
  const configured = env.DSH_NUGET_CHAIN_RUNNER;
  if (configured !== undefined && configured.length > 0) {
    if (!isAbsolute(configured)) {
      throw new RunnerError('CHAIN_UNTRUSTED', `DSH_NUGET_CHAIN_RUNNER must be absolute, got ${JSON.stringify(configured)}`);
    }
    const resolved = trustedExecutable('nuget-chain-runner', configured, cwd);
    if (resolved === undefined) {
      throw new RunnerError(
        'CHAIN_UNAVAILABLE',
        `chained runner ${JSON.stringify(configured)} is not a trusted regular file`,
      );
    }
    return resolved;
  }
  // import.meta.resolve walks up from this module's realpath, which is the
  // source checkout when the bundle is installed as a symlink; also resolve
  // from the invoked (symlinked) path so the profile's node_modules is seen.
  const candidates = [];
  try {
    candidates.push(fileURLToPath(import.meta.resolve('dsh-nvrun/runner')));
  } catch {
    // not resolvable from the module itself
  }
  const invoked = process.argv[1];
  if (invoked !== undefined && isAbsolute(invoked)) {
    try {
      candidates.push(createRequire(invoked).resolve('dsh-nvrun/runner.js'));
    } catch {
      // nvrun absent beside the invoked path
    }
  }
  for (const candidate of unique(candidates)) {
    const resolved = trustedExecutable('nuget-chain-runner', candidate, cwd);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

/**
 * @returns {string[]}
 */
function probeCommand() {
  for (const candidate of ['/bin/true', '/usr/bin/true']) {
    if (existsSync(candidate)) return [candidate];
  }
  return [process.execPath, '-e', 'process.exit(0)'];
}

/**
 * @param {{ error?: Error, status: number | null, stderr?: string }} result
 * @returns {string}
 */
function preflightDetail(result) {
  const line = String(result.stderr ?? '')
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value.length > 0);
  return line ?? `exit status ${result.status ?? 'signal'}`;
}

/**
 * @param {string} code
 * @param {string} name
 * @param {string} runner
 * @param {readonly string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {void}
 */
function preflightRunner(code, name, runner, args, env, cwd) {
  const result = spawnSync(runner, args, {
    cwd,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: PROBE_TIMEOUT_MS,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new RunnerError(code, `${name} failed before executing the command: ${preflightDetail(result)}`);
  }
}

/**
 * @param {string} command
 * @param {readonly string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {Promise<number>}
 */
function spawnRunner(command, args, env, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
    let settled = false;
    /**
     * @param {NodeJS.Signals} signal
     * @returns {void}
     */
    const forward = (signal) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    const listeners = FORWARDED_SIGNALS.map((signal) => {
      const handler = () => forward(signal);
      process.on(signal, handler);
      return { signal, handler };
    });
    const cleanup = () => {
      listeners.forEach(({ signal, handler }) => {
        process.off(signal, handler);
      });
    };
    /**
     * @param {number | null} code
     * @param {NodeJS.Signals | null} signal
     * @returns {void}
     */
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code !== null) {
        resolve(code);
        return;
      }
      resolve(128 + (signal === null ? 1 : (osConstants.signals[signal] ?? 1)));
    };
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
    child.once('close', finish);
  });
}

/**
 * Execute one provider argv with the NuGet cache granted.
 * @param {readonly string[]} argv tokens after the runner command
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {Promise<number>}
 */
export async function runRunner(argv, env = process.env, cwd = process.cwd()) {
  if (process.platform !== 'linux') {
    throw new RunnerError('UNSUPPORTED_PLATFORM', `unsupported platform ${process.platform}`);
  }
  const profile = parseProfile(argv);
  const access = env.DSH_NUGET_ACCESS === 'ro' ? 'ro' : 'rw';
  const grants = nugetGrantPaths(env);
  const bwrapArgs = extendedBwrapArgs(profile, grants, access);

  const chained = resolveChainedRunner(env, cwd);
  if (chained !== undefined) {
    // Deliberately silent: per-command stderr notes leak profile layout and
    // pollute command output (audit F3). Chain selection is verifiable via the
    // unit marker test instead.
    const childEnv = { ...env };
    if (env.DSH_NUGET_RUNNER === 'bwrap' || env.DSH_NUGET_RUNNER === 'landlock') {
      childEnv.DSH_GPU_RUNNER = env.DSH_NUGET_RUNNER;
    }
    return spawnRunner(process.execPath, [chained, ...bwrapArgs, '--', ...profile.command], childEnv, cwd);
  }

  const mode = env.DSH_NUGET_RUNNER === 'bwrap' || env.DSH_NUGET_RUNNER === 'landlock' ? env.DSH_NUGET_RUNNER : 'auto';
  let selected;
  if (mode === 'landlock') {
    const exe = await resolveLandlock(env, cwd);
    if (exe === undefined) {
      throw new RunnerError('LANDLOCK_UNAVAILABLE', 'no landlock-run initiator found');
    }
    selected = { backend: 'landlock', exe };
  } else {
    const exe = resolveExecutable('bwrap', 'DSH_NUGET_BWRAP', BWRAP_CANDIDATES, env, cwd);
    if (exe === undefined && mode === 'auto') {
      const landlock = await resolveLandlock(env, cwd);
      if (landlock !== undefined) selected = { backend: 'landlock', exe: landlock };
    }
    if (selected === undefined) {
      if (exe === undefined) {
        throw new RunnerError('BWRAP_UNAVAILABLE', 'no bwrap executable found');
      }
      selected = { backend: 'bwrap', exe };
    }
  }

  const args =
    selected.backend === 'bwrap'
      ? [...bwrapArgs, '--', ...profile.command]
      : landlockArgv(profile, grants, access);
  const probeProfile = { ...profile, command: probeCommand() };
  const probeArgs =
    selected.backend === 'bwrap'
      ? [...bwrapArgs, '--', ...probeProfile.command]
      : landlockArgv(probeProfile, grants, access);
  preflightRunner(
    selected.backend === 'bwrap' ? 'BWRAP_UNAVAILABLE' : 'LANDLOCK_UNAVAILABLE',
    selected.backend,
    selected.exe,
    probeArgs,
    env,
    cwd,
  );
  return spawnRunner(selected.exe, args, env, cwd);
}

/**
 * @param {readonly string[]} argv full process.argv
 * @returns {Promise<void>}
 */
async function main(argv) {
  try {
    process.exitCode = await runRunner(argv.slice(2));
  } catch (error) {
    diagnostic(error instanceof Error ? error.message : String(error));
    process.exit(FAILURE_EXIT);
  }
}

/**
 * @returns {boolean}
 */
function isCliEntry() {
  const self = process.argv[1];
  if (self === undefined) return false;
  try {
    return realpathSync(self) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isCliEntry()) {
  void main(process.argv);
}