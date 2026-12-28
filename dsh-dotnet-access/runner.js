/**
 * Dotnet access runner for the official sandbox-local `runnerCommand` seam.
 *
 * The DSH sandbox provider hands this process the full confinement argv it
 * would have passed to bwrap (or its landlock equivalent) and expects the
 * wrapper to execute the caller's command under that confinement. This runner
 * parses the provider profile, adds the dotnet template engine cache
 * (~/.templateengine) and the dotnet data directory (~/.local/share/dotnet)
 * as grants, and executes bwrap / landlock-run itself: the bundle is
 * self-contained with no runtime dependencies. As a purely additive
 * compatibility step it chains into dsh-nuget-access when that plugin is
 * installed, so the NuGet cache grants survive (dsh-nuget-access in turn
 * chains into dsh-nvrun when present, so the GPU device grants survive too);
 * those plugins are never required and their absence changes nothing.
 *
 * Provider argv contract (see @deepseek-ai/dsh-sandbox-local):
 *   [...runnerCommand, ...profileArgs, '--', ...command]
 * where profileArgs uses the bwrap dialect: --ro-bind/--bind src dst (equal
 * absolute normalized paths), --dev /dev, --proc /proc, --tmpfs /tmp,
 * --unshare-pid, --die-with-parent.
 *
 * Environment knobs:
 *   DSH_DOTNET_PATHS        colon-separated absolute directories; replaces auto-detection
 *   DSH_DOTNET_ACCESS       'rw' (default) or 'ro'
 *   DSH_DOTNET_RUNNER       'auto' (default), 'bwrap', or 'landlock' (fallback only)
 *   DSH_DOTNET_BWRAP        absolute path to the bwrap executable
 *   DSH_DOTNET_LANDLOCK_RUN absolute path to the landlock-run initiator
 *   DSH_DOTNET_CHAIN_RUNNER absolute path to another runner to chain into
 *
 * Failure contract: wrapper-owned failures print `dsh-dotnet-runner: ...` to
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
const DIAGNOSTIC_PREFIX = 'dsh-dotnet-runner:';
const NOTE_PREFIX = 'dsh-dotnet-access note:';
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
    note(`grant ${JSON.stringify(resolved)} covers system paths; check DSH_DOTNET_PATHS configuration`);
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
 * Auto-detected dotnet data directories are created when missing so the rw
 * grant covers them on a fresh machine too: inside the sandbox their parent
 * is read-only, so the dotnet tooling cannot create them itself on first
 * use. Explicit DSH_DOTNET_PATHS entries are never created.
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
 * Directories that hold dotnet tooling data outside the workspace: the
 * template engine cache ~/.templateengine (template packages installed by
 * `dotnet new install`) and the dotnet XDG data directory ($XDG_DATA_HOME/dotnet
 * by default — run-file artifacts and discovery caches). DSH_DOTNET_PATHS
 * replaces auto-detection entirely. Auto-detected directories are created
 * when missing; see ensureGrantDirectory.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
function dotnetGrantPaths(env) {
  const override = env.DSH_DOTNET_PATHS;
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
    [join(home, '.templateengine'), join(dataHome, 'dotnet')]
      .map((candidate) => grantDirectory(ensureGrantDirectory(candidate), false))
      .filter((value) => value !== undefined),
  );
}

/**
 * Append the dotnet data grants to the provider's bwrap args. Later bind wins, so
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
 * Resolve one chain-runner candidate into the path to spawn. The path as
 * spelled is returned rather than its realpath: linked bundles are spawned
 * through their node_modules symlink exactly like the provider spawns
 * runnerCommand itself, and the chained runner resolves further runners
 * (dsh-nuget-access -> dsh-nvrun) from process.argv[1], which must stay the
 * profile-side spelling to see the profile's node_modules.
 * @param {string} name
 * @param {string} candidate
 * @param {string} cwd
 * @param {boolean} excludeWorkspace when true, also reject candidates whose
 *   realpath is inside the caller's workspace. Explicit overrides keep that
 *   strict posture; auto-resolved candidates skip it because linked bundle
 *   installs legitimately realpath into the user's checkout (possibly the
 *   session's own workspace), and the provider spawns those very paths
 *   without a workspace check — the resolution sources here are the profile's
 *   node_modules and the module graph, not the session cwd.
 * @returns {string | undefined} the spawnable path when the candidate is trusted
 */
function trustedChainRunner(name, candidate, cwd, excludeWorkspace) {
  try {
    const stats = statSync(candidate);
    if (!stats.isFile()) return undefined;
    const resolved = realpathSync(candidate);
    if (!statSync(resolved).isFile()) return undefined;
    if (excludeWorkspace && isInsideWorkspace(resolved, realpathSync(cwd))) return undefined;
    return candidate;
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
  return resolveExecutable('landlock-run', 'DSH_DOTNET_LANDLOCK_RUN', candidates, env, cwd);
}

/**
 * Resolve the runner to chain into so existing grants survive the new ones.
 * Preference order: an explicit DSH_DOTNET_CHAIN_RUNNER override, then
 * dsh-nuget-access (whose own runner chains into dsh-nvrun when present, so
 * the NuGet cache and GPU device grants survive too), then dsh-nvrun
 * directly. Returns undefined when nothing usable is installed.
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {{ path: string, isNvrun: boolean, configured: boolean } | undefined}
 */
function resolveChainedRunner(env, cwd) {
  const configured = env.DSH_DOTNET_CHAIN_RUNNER;
  if (configured !== undefined && configured.length > 0) {
    if (!isAbsolute(configured)) {
      throw new RunnerError('CHAIN_UNTRUSTED', `DSH_DOTNET_CHAIN_RUNNER must be absolute, got ${JSON.stringify(configured)}`);
    }
    const resolved = trustedChainRunner('dotnet-chain-runner', configured, cwd, true);
    if (resolved === undefined) {
      throw new RunnerError('CHAIN_UNAVAILABLE', `chained runner ${JSON.stringify(configured)} is not a trusted regular file`);
    }
    return { path: resolved, isNvrun: false, configured: true };
  }
  // import.meta.resolve walks up from this module's realpath, which is the
  // source checkout when the bundle is installed as a symlink; also resolve
  // from the invoked (symlinked) path so the profile's node_modules is seen.
  const invoked = process.argv[1];
  /**
   * @param {string} specifier
   * @param {string} file
   * @returns {string | undefined}
   */
  const resolveCandidate = (specifier, file) => {
    try {
      const resolved = fileURLToPath(import.meta.resolve(specifier));
      if (trustedChainRunner('chain-runner', resolved, cwd, false) !== undefined) return resolved;
    } catch {
      // not resolvable from the module itself
    }
    if (invoked !== undefined && isAbsolute(invoked)) {
      try {
        const resolved = createRequire(invoked).resolve(file);
        if (trustedChainRunner('chain-runner', resolved, cwd, false) !== undefined) return resolved;
      } catch {
        // absent beside the invoked path
      }
    }
    return undefined;
  };
  const nuget = resolveCandidate(
    '@supinepandora43/dsh-nuget-access/runner',
    '@supinepandora43/dsh-nuget-access/runner.js',
  );
  if (nuget !== undefined) return { path: nuget, isNvrun: false, configured: false };
  const nvrun = resolveCandidate('dsh-nvrun/runner', 'dsh-nvrun/runner.js');
  if (nvrun !== undefined) return { path: nvrun, isNvrun: true, configured: false };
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
 * Execute one provider argv with the dotnet data directories granted.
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
  const access = env.DSH_DOTNET_ACCESS === 'ro' ? 'ro' : 'rw';
  const grants = dotnetGrantPaths(env);
  const bwrapArgs = extendedBwrapArgs(profile, grants, access);

  const chained = resolveChainedRunner(env, cwd);
  if (chained !== undefined) {
    // Deliberately silent: per-command stderr notes leak profile layout and
    // pollute command output. Chain selection is verifiable by inspecting the
    // spawned argv instead.
    const childEnv = { ...env };
    const backend = env.DSH_DOTNET_RUNNER;
    if (backend === 'bwrap' || backend === 'landlock') {
      // Forward the backend choice in the spelling each target understands:
      // dsh-nvrun reads DSH_GPU_RUNNER; dsh-nuget-access reads DSH_NUGET_RUNNER
      // and forwards DSH_GPU_RUNNER onward to nvrun itself.
      if (chained.isNvrun) childEnv.DSH_GPU_RUNNER = backend;
      else if (!chained.configured) childEnv.DSH_NUGET_RUNNER = backend;
    }
    return spawnRunner(process.execPath, [chained.path, ...bwrapArgs, '--', ...profile.command], childEnv, cwd);
  }

  const mode = env.DSH_DOTNET_RUNNER === 'bwrap' || env.DSH_DOTNET_RUNNER === 'landlock' ? env.DSH_DOTNET_RUNNER : 'auto';
  let selected;
  if (mode === 'landlock') {
    const exe = await resolveLandlock(env, cwd);
    if (exe === undefined) {
      throw new RunnerError('LANDLOCK_UNAVAILABLE', 'no landlock-run initiator found');
    }
    selected = { backend: 'landlock', exe };
  } else {
    const exe = resolveExecutable('bwrap', 'DSH_DOTNET_BWRAP', BWRAP_CANDIDATES, env, cwd);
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