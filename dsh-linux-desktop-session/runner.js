/**
 * Linux desktop session environment runner for the official sandbox-local
 * `runnerCommand` seam.
 *
 * The DSH sandbox provider hands this process the full confinement argv it
 * would have passed to bwrap (or its landlock equivalent) and expects the
 * wrapper to execute the caller's command under that confinement. This runner
 * parses the provider profile, reads the resolved desktop-session plan the
 * host half wrote (session uid, Wayland socket, D-Bus bus address, X11
 * display + cookie), re-validates each stored value against the live
 * filesystem, and:
 *
 *   1. bind-mounts the XDG runtime directory read-write into the sandbox so
 *      the session sockets are reachable (and writable, for app state),
 *   2. injects WAYLAND_DISPLAY / XDG_RUNTIME_DIR /
 *      DBUS_SESSION_BUS_ADDRESS (plus DISPLAY / XAUTHORITY when an X
 *      server is present) into the confinement process's environment,
 *      which bwrap / landlock-run pass through to the command. An ambient
 *      PULSE_SERVER, if the runner's environment carries one, reaches the
 *      command through the inherited environment untouched — it is never
 *      validated, injected, or stripped.
 *
 * so GUI apps launched from sandboxed agent commands (including X11 apps
 * under Wine, which need DISPLAY plus the session's xauth cookie) find the
 * running desktop session instead of failing with "XDG_RUNTIME_DIR is
 * invalid or not set" or "Authorization required". The bundle is
 * runner is self-contained with no runtime dependencies. As a purely
 * additive compatibility step it chains into dsh-dotnet-access,
 * dsh-nuget-access, or dsh-nvrun when one of them is installed (so their
 * filesystem / device grants survive); none is required and their absence
 * changes nothing. A sibling linked from this checkout resolves inside the
 * session workspace; such a candidate is trusted only when the profile's own
 * node_modules resolves the same package file, and is handed off in its
 * profile-symlink invocation form so the sibling's own onward chain
 * resolution still sees the profile (see resolveChainedRunner).
 *
 * Provider argv contract (see @deepseek-ai/dsh-sandbox-local):
 *   [...runnerCommand, ...profileArgs, '--', ...command]
 * where profileArgs uses the bwrap dialect: --ro-bind/--bind src dst (equal
 * absolute normalized paths), --dev /dev, --proc /proc, --tmpfs /tmp,
 * --unshare-pid, --die-with-parent.
 *
 * The runner never discovers: discovery happens in the DSH host process
 * (discover.js, driven by index.js at activation and every settings
 * commit), and this runner only injects the stored values after a liveness
 * check — a relogin can stale a socket name or cookie path, and a stale
 * value is omitted with a note rather than acted on. Socket and display
 * names are never hardcoded there either — compositors and X servers pick
 * the first free index (wayland-0/1, :0/:1) and the indices change across
 * relogins and server restarts.
 *
 * Settings bridge: the host half of this bundle (index.js) resolves the
 * settings-page choices into concrete environment values and projects them
 * in two forms, which this runner reads on every invocation:
 *   the bridge file ~/.dsh/linux-desktop-session/config.json, and — with
 *   the host's host-env projection on (the default) — the same values under
 *   their direct environment-variable names (WAYLAND_DISPLAY,
 *   XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, DISPLAY, XAUTHORITY) in this
 *   process's environment. The runner checks the direct names first (they
 *   are deliberately not DSH_-prefixed, because the deployed host scrubs
 *   DSH_* names out of the ambient base — see the knobs note below) and
 *   falls back to the bridge file. The runner re-validates every value it
 *   read and hands the confined command only the validated copies: the
 *   direct names are stripped from the child environment first, so a stale
 *   ambient value never reaches the command unvalidated.
 *   { sessionUid, waylandDisplay, dbusAddress, DISPLAY, XAUTHORITY }
 * The bridge stores resolved env values, not user plugin configuration;
 * `sessionUid` is always present and a key is omitted when the session has
 * no such value — missing means "do not inject that variable". The home is
 * `~/.dsh`, unconditionally — never `$DSH_HOME` — the inlined
 * `defaultDshHome()` at the top of this file, the same value the host half
 * computes.
 * Older bridge shapes (development artifacts; never published) are
 * tolerated: pinnedWaylandDisplay maps onto waylandDisplay, an absolute
 * pinnedRuntimeDir is used directly as the runtime dir, and dbus: true
 * derives the runtime-dir bus address.
 * Precedence: environment knobs (below) > direct env-variable names >
 * bridge file values.
 * A missing or unreadable projection means "no plan" — the runner is a
 * plain passthrough.
 *
 * Environment knobs (read from the runner process's environment; note the
 * deployed host scrubs DSH_* variables, so through the installed seam these
 * are inert — they matter for programmatic runRunner() use and tests):
 *   DSH_LINUX_DESKTOP_BRIDGE          bridge-file path override
 *   DSH_LINUX_DESKTOP_RUNTIME_DIR     absolute runtime dir; overrides the stored session
 *   DSH_LINUX_DESKTOP_WAYLAND_DISPLAY Wayland socket name; overrides the stored value
 *   DSH_LINUX_DESKTOP_DBUS_ADDRESS    unix:path=… D-Bus address; overrides the stored value
 *   DSH_LINUX_DESKTOP_SESSION_DISABLE '1'/'true'/'yes' disables all injection
 *   DSH_LINUX_DESKTOP_RUNNER          'auto' (default), 'bwrap', 'landlock'
 *   DSH_LINUX_DESKTOP_BWRAP           absolute path to the bwrap executable
 *   DSH_LINUX_DESKTOP_LANDLOCK_RUN    absolute path to the landlock-run initiator
 *   DSH_LINUX_DESKTOP_CHAIN_RUNNER    absolute path to another runner to chain into
 *
 * Failure contract: wrapper-owned failures print `dsh-linux-desktop-runner: ...`
 * to stderr and exit 125 so DSH classifies them as runner failures instead of
 * command failures. Non-fatal notes use a different prefix so they never
 * match the fatal signature.
 */
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, existsSync, readFileSync, realpathSync, statSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import * as osConstants from 'node:constants';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The default DSH home: `~/.dsh`, unconditionally — the same value the
 * official `@deepseek-ai/dsh-home-paths` `defaultDshHome()` returns,
 * inlined so this runner stays self-contained (a linked bundle's source
 * directory has no node_modules to resolve `@deepseek-ai/*` from).
 */
function defaultDshHome() {
  return join(homedir(), '.dsh');
}

const FAILURE_EXIT = 125;
const PROBE_TIMEOUT_MS = 3000;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
const DIAGNOSTIC_PREFIX = 'dsh-linux-desktop-runner:';
const NOTE_PREFIX = 'dsh-linux-desktop-session note:';
const X11_SOCKET_DIR = '/tmp/.X11-unix';
/**
 * The direct environment-variable names: with the host's host-env
 * projection on (the default), the host projects the resolved session
 * values into its environment under their direct names — the very names the
 * runner injects into the confined command. readPlan checks them before the
 * bridge file; runRunner strips them from the child environment and passes
 * through only the validated copies, so a stale ambient value never reaches
 * the command.
 */
const DIRECT_ENV_VARS = [
  ['runtimeDir', 'XDG_RUNTIME_DIR'],
  ['waylandDisplay', 'WAYLAND_DISPLAY'],
  ['dbusAddress', 'DBUS_SESSION_BUS_ADDRESS'],
  ['display', 'DISPLAY'],
  ['xauthority', 'XAUTHORITY'],
];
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
  if (!isAbsolute(value) || value !== normalize(value) || (value !== '/' && value.endsWith('/'))) {
    throw new RunnerError(code, `${detail}: ${JSON.stringify(value)} is not a normalized absolute path`);
  }
}

/**
 * Parse the provider's bwrap-dialect argv into a reusable profile. Mirrors
 * @deepseek-ai/dsh-nuget-access's grammar so extended profiles stay chainable.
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
 * @param {string} path
 * @returns {boolean} true when `path` exists and is a unix domain socket
 */
function isSocket(path) {
  try {
    return lstatSync(path).isSocket();
  } catch {
    return false;
  }
}


/**
 * @param {string} path
 * @param {number} uid
 * @returns {boolean} true when `path` is an existing directory owned by `uid`
 *   that this process can read — the runtime dir of a pinned session user,
 *   which another user's 0700 directory only exposes to root
 */
function isReadableSessionDirectory(path, uid) {
  try {
    const stats = statSync(path);
    if (!stats.isDirectory() || stats.uid !== uid) return false;
    accessSync(path, osConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the resolved injection plan. Source order: the
 * direct environment-variable names (the host-env projection — on by
 * default — projects the same values there), else the bridge file written
 * by the host half of this bundle. Both carry
 * concrete environment values computed in the DSH host process
 * (discover.js, driven by index.js) — this runner never discovers, it only
 * re-validates liveness and injects what it finds. A missing source means
 * "no plan" — silently; the runner is then a plain passthrough. The
 * environment projection carries the five session variables under their
 * direct names and no session uid — XDG_RUNTIME_DIR replaces the
 * /run/user/<uid> derivation below — and a name it does not carry simply
 * means "do not inject that variable", the same as a missing bridge key.
 * The default home is `~/.dsh`, unconditionally — the inlined
 * `defaultDshHome()` at the top of this file.
 * Older bridge shapes are tolerated (development artifacts; never
 * published): `pinnedWaylandDisplay` maps onto `waylandDisplay`, an
 * absolute `pinnedRuntimeDir` is used directly as the runtime dir, and a
 * v2 `dbus: true` derives the runtime-dir bus address. A v2 `injectX11`
 * has no stored X values to map onto — nothing is injected for X11.
 * @param {Record<string, string | undefined>} env
 * @returns {{ runtimeDir: string, sessionUid: string, waylandDisplay: string, dbusAddress: string, display: string, xauthority: string, legacyDbus: boolean }}
 */
function readPlan(env) {
  /** @type {{ runtimeDir: string, sessionUid: string, waylandDisplay: string, dbusAddress: string, display: string, xauthority: string, legacyDbus: boolean }} */
  const plan = { runtimeDir: '', sessionUid: '', waylandDisplay: '', dbusAddress: '', display: '', xauthority: '', legacyDbus: false };
  let transportSeen = false;
  for (const [field, name] of DIRECT_ENV_VARS) {
    const value = env[name];
    if (value !== undefined && value.trim().length > 0) {
      transportSeen = true;
      plan[field] = value.trim();
    }
  }
  if (transportSeen) return plan;
  const override = env.DSH_LINUX_DESKTOP_BRIDGE;
  const path =
    override !== undefined && override.length > 0 && isAbsolute(override)
      ? override
      : join(defaultDshHome(), 'linux-desktop-session', 'config.json');
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return plan;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return plan;
  return mapPlan(raw, plan);
}

/**
 * Map one bridge-shaped JSON object onto the plan fields, legacy keys
 * included. Mutates and returns `plan`.
 * @param {object} raw
 * @param {{ runtimeDir: string, sessionUid: string, waylandDisplay: string, dbusAddress: string, display: string, xauthority: string, legacyDbus: boolean }} plan
 * @returns {typeof plan}
 */
function mapPlan(raw, plan) {
  /**
   * @param {unknown} value
   * @returns {string}
   */
  const str = (value) => (typeof value === 'string' ? value.trim() : '');
  plan.sessionUid = str(raw.sessionUid);
  plan.waylandDisplay = str(raw.waylandDisplay);
  plan.dbusAddress = str(raw.dbusAddress);
  plan.display = str(raw.DISPLAY);
  plan.xauthority = str(raw.XAUTHORITY);
  // Legacy mappings (see the readPlan docstring).
  if (plan.waylandDisplay === '') plan.waylandDisplay = str(raw.pinnedWaylandDisplay);
  const pinnedRuntimeDir = str(raw.pinnedRuntimeDir);
  if (pinnedRuntimeDir !== '' && isAbsolute(pinnedRuntimeDir)) plan.runtimeDir = pinnedRuntimeDir;
  plan.legacyDbus = raw.dbus === true && plan.dbusAddress === '';
  return plan;
}

/**
 * Desktop session environment for this invocation. `binds` lists absolute
 * host paths to bind read-write into the sandbox; `env` carries the
 * variables to inject into the confinement process (which passes them to the
 * command).
 * @typedef {object} DesktopSession
 * @property {string[]} binds
 * @property {Record<string, string>} env
 */

/**
 * Turn the stored plan into the injection plan. Each stored value is
 * re-validated against the live filesystem — the plan was resolved in the
 * host process and a relogin can stale it — and injected when it still
 * holds, or omitted with a note when it does not. An empty plan (no binds,
 * no env) makes the runner a plain confinement passthrough: the normal
 * result on machines with no active graphical session, or when the bridge
 * file is missing.
 * @param {Record<string, string | undefined>} env
 * @param {ReturnType<typeof readPlan>} plan
 * @returns {DesktopSession}
 */
function executePlan(env, plan) {
  if (env.DSH_LINUX_DESKTOP_SESSION_DISABLE !== undefined) {
    const disabled = env.DSH_LINUX_DESKTOP_SESSION_DISABLE.toLowerCase();
    if (disabled === '1' || disabled === 'true' || disabled === 'yes') {
      return { binds: [], env: {} };
    }
  }
  const injected = {};
  const binds = [];

  // 1. Runtime dir: env knob > legacy pinned dir > /run/user/<sessionUid>.
  //    The stored session is re-validated (existence, ownership,
  //    readability) because the plan can be stale.
  let runtimeDir = '';
  const override = env.DSH_LINUX_DESKTOP_RUNTIME_DIR;
  if (override !== undefined && override.length > 0) {
    if (!isAbsolute(override)) {
      note(`ignoring non-absolute DSH_LINUX_DESKTOP_RUNTIME_DIR ${JSON.stringify(override)}`);
    } else if (existsSync(override)) {
      runtimeDir = normalize(override);
    } else {
      note(`DSH_LINUX_DESKTOP_RUNTIME_DIR ${JSON.stringify(override)} does not exist`);
    }
  }
  if (runtimeDir === '' && plan.runtimeDir !== '') {
    if (existsSync(plan.runtimeDir)) runtimeDir = plan.runtimeDir;
    else note(`pinned runtime dir ${JSON.stringify(plan.runtimeDir)} no longer exists`);
  }
  if (runtimeDir === '' && plan.sessionUid !== '') {
    const candidate = `/run/user/${plan.sessionUid}`;
    if (isReadableSessionDirectory(candidate, Number(plan.sessionUid))) {
      runtimeDir = candidate;
    } else {
      note(`session user ${JSON.stringify(plan.sessionUid)} has no readable runtime dir at ${candidate}`);
    }
  }
  if (runtimeDir !== '' && existsSync(runtimeDir)) {
    injected.XDG_RUNTIME_DIR = runtimeDir;
    // The runtime dir itself must be visible and writable inside the
    // sandbox: Wayland/D-Bus/PipeWire sockets and the xauth cookie live
    // there, and GUI apps keep state (dconf, icon cache) there. Later binds
    // win, so this overrides the provider's read-only root bind for that
    // path only.
    binds.push(runtimeDir);
  } else {
    runtimeDir = '';
  }

  // 2. Wayland display: env knob > stored value; the socket must be live.
  let waylandDisplay = env.DSH_LINUX_DESKTOP_WAYLAND_DISPLAY;
  if (waylandDisplay === undefined || waylandDisplay.length === 0) waylandDisplay = plan.waylandDisplay;
  if (waylandDisplay !== undefined && waylandDisplay.length > 0) {
    if (runtimeDir !== '' && isSocket(join(runtimeDir, waylandDisplay))) {
      injected.WAYLAND_DISPLAY = waylandDisplay;
    } else {
      const where = runtimeDir === '' ? '(no runtime dir)' : runtimeDir;
      note(`stored wayland display ${JSON.stringify(waylandDisplay)} is not a live socket in ${where}`);
    }
  }

  // 3. Session D-Bus bus: env knob > stored address; legacy v2 derivation.
  let dbusAddress = env.DSH_LINUX_DESKTOP_DBUS_ADDRESS;
  if (dbusAddress === undefined || dbusAddress.length === 0) dbusAddress = plan.dbusAddress;
  if (dbusAddress === '' && plan.legacyDbus && runtimeDir !== '') {
    const bus = join(runtimeDir, 'bus');
    if (isSocket(bus)) dbusAddress = `unix:path=${bus}`;
  }
  if (dbusAddress !== undefined && dbusAddress.length > 0) {
    const match = /^unix:path=(.+)$/.exec(dbusAddress);
    if (match !== null && isSocket(match[1])) {
      injected.DBUS_SESSION_BUS_ADDRESS = dbusAddress;
    } else {
      note(`stored D-Bus address ${JSON.stringify(dbusAddress)} is not a live unix socket address`);
    }
  }

  // 4. X11 side: the stored display must have a live socket, and its cookie
  //    file must still exist. X11 apps under Wine need both — without
  //    XAUTHORITY they die with "Authorization required".
  if (plan.display !== '') {
    const match = /^:(\d+)$/.exec(plan.display);
    const socket = match !== null ? join(X11_SOCKET_DIR, `X${match[1]}`) : undefined;
    if (socket !== undefined && isSocket(socket)) {
      injected.DISPLAY = plan.display;
      if (plan.xauthority !== '') {
        if (existsSync(plan.xauthority)) injected.XAUTHORITY = plan.xauthority;
        else note(`stored xauth cookie ${JSON.stringify(plan.xauthority)} no longer exists`);
      }
      if (existsSync(X11_SOCKET_DIR)) binds.push(X11_SOCKET_DIR);
    } else {
      note(`stored DISPLAY ${JSON.stringify(plan.display)} has no live socket in ${X11_SOCKET_DIR}`);
    }
  }

  return { binds: unique(binds), env: injected };
}

/**
 * Append the session binds to the provider's bwrap args. Later bind wins, so
 * the grants override the root ro-bind without touching policy elsewhere.
 * @param {{ bwrapArgs: string[] }} profile
 * @param {readonly string[]} binds
 * @returns {string[]}
 */
function extendedBwrapArgs(profile, binds) {
  const args = [...profile.bwrapArgs];
  for (const bind of binds) {
    args.push('--bind', bind, bind);
  }
  return args;
}

/**
 * Translate an extended profile into landlock-run initiator args. The runtime
 * dir and X11 socket dir join the writable path grants.
 * @param {{ readOnly: string[], readWrite: string[], command: string[] }} profile
 * @param {readonly string[]} binds
 * @returns {string[]}
 */
function landlockArgv(profile, binds) {
  const readOnly = unique(['/', ...profile.readOnly]);
  const readWrite = unique(['/dev/null', ...profile.readWrite, ...binds]);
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
  return path === root || path.startsWith(`${root}/`);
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
  return resolveExecutable('landlock-run', 'DSH_LINUX_DESKTOP_LANDLOCK_RUN', candidates, env, cwd);
}

/**
 * The profile's node_modules root above an invoked runner path, when the
 * runner was invoked from a profile install (`<profile>/node_modules/<pkg>/…`).
 * Undefined for any other invocation (e.g. a direct development run), which
 * keeps chain candidates subject to the plain workspace rule.
 * @param {string | undefined} invoked
 * @returns {string | undefined}
 */
function profileNodeModulesRoot(invoked) {
  if (invoked === undefined || !isAbsolute(invoked)) return undefined;
  let dir = dirname(invoked);
  while (dir !== dirname(dir)) {
    if (basename(dir) === 'node_modules') return dir;
    dir = dirname(dir);
  }
  return undefined;
}

/**
 * Express a trusted candidate in the profile-symlink invocation form:
 * `<profile node_modules>/<package dir>/<file within the package>`. The
 * chained runner re-resolves its own onward chain from `process.argv[1]`,
 * and only this form keeps the profile's node_modules visible to that
 * resolution — handing off the workspace realpath would silently break
 * sibling chains (nuget-access finding nvrun, for one). Falls back to the
 * candidate itself when the file cannot be expressed inside the linked
 * package directory.
 * @param {string} profileNm the profile's node_modules root
 * @param {string} spec the resolved package spec
 * @param {string} candidate realpath of the trusted file
 * @returns {string} the invocation form, or the candidate unchanged
 */
function profileFormOf(profileNm, spec, candidate) {
  const parts = spec.split('/');
  const pkgRel = parts.slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  const pkgLink = join(profileNm, pkgRel);
  let rel;
  try {
    rel = relative(realpathSync(pkgLink), candidate);
  } catch {
    return candidate;
  }
  if (rel === '' || rel === '..' || rel.startsWith('../')) return candidate;
  const form = join(pkgLink, rel);
  try {
    if (statSync(form).isFile() && realpathSync(form) === candidate) return form;
  } catch {
    // not expressible through the profile link
  }
  return candidate;
}

/**
 * Resolve a sibling runner when installed so filesystem and device grants
 * from dsh-dotnet-access, dsh-nuget-access, or dsh-nvrun survive the session
 * extension. Order matters: dotnet-access chains onward to nuget-access and
 * nvrun itself, so the first usable candidate wins. Returns undefined when
 * none is installed or usable.
 *
 * Trust: a candidate outside the session workspace is trusted as a regular
 * file. A candidate whose realpath is inside the workspace — what linked
 * sibling bundles look like, since their source checkouts are linked from
 * the profile — is trusted only when the profile's own node_modules resolves
 * the very same package file (the operator's install link); a workspace-
 * internal shadow that node resolution from the invoked path might hit first
 * is never trusted.
 * Workspace-internal candidates are handed off in their profile-symlink
 * invocation form (see profileFormOf) so the chained runner's own onward
 * chain resolution still sees the profile's node_modules; the same holds
 * for directly trusted candidates when the cwd is narrower than the
 * workspace (a linked sibling then sits outside the cwd entirely).
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {{ path: string, backendKnob: string } | undefined}
 */
export function resolveChainedRunner(env, cwd) {
  const configured = env.DSH_LINUX_DESKTOP_CHAIN_RUNNER;
  if (configured !== undefined && configured.length > 0) {
    if (!isAbsolute(configured)) {
      throw new RunnerError('CHAIN_UNTRUSTED', `DSH_LINUX_DESKTOP_CHAIN_RUNNER must be absolute, got ${JSON.stringify(configured)}`);
    }
    const resolved = trustedExecutable('linux-desktop-chain-runner', configured, cwd);
    if (resolved === undefined) {
      throw new RunnerError(
        'CHAIN_UNAVAILABLE',
        `chained runner ${JSON.stringify(configured)} is not a trusted regular file`,
      );
    }
    return { path: resolved, backendKnob: '' };
  }
  // import.meta.resolve walks up from this module's realpath, which is the
  // source checkout when the bundle is installed as a symlink; also resolve
  // from the invoked (symlinked) path so the profile's node_modules is seen.
  const candidates = [
    { spec: '@supinepandora43/dsh-dotnet-access/runner.js', backendKnob: 'DSH_DOTNET_RUNNER' },
    { spec: '@supinepandora43/dsh-nuget-access/runner.js', backendKnob: 'DSH_NUGET_RUNNER' },
    { spec: 'dsh-nvrun/runner', backendKnob: 'DSH_GPU_RUNNER' },
    { spec: 'dsh-nvrun/runner.js', backendKnob: 'DSH_GPU_RUNNER' },
  ];
  const invoked = process.argv[1];
  const profileNm = profileNodeModulesRoot(invoked);
  for (const { spec, backendKnob } of candidates) {
    const paths = [];
    try {
      paths.push(fileURLToPath(import.meta.resolve(spec)));
    } catch {
      // not resolvable from the module itself
    }
    if (invoked !== undefined && isAbsolute(invoked)) {
      try {
        paths.push(createRequire(invoked).resolve(spec));
      } catch {
        // absent beside the invoked path
      }
    }
    for (const candidate of unique(paths)) {
      const resolved = trustedExecutable('linux-desktop-chain-runner', candidate, cwd);
      if (resolved !== undefined) {
        // Directly trusted (outside the session cwd): still hand off the
        // profile-symlink invocation form when this is a profile install, so
        // the chained runner's own sibling resolution sees the profile (a
        // narrower cwd makes linked siblings "outside" the workspace).
        return {
          path: profileNm === undefined ? resolved : profileFormOf(profileNm, spec, resolved),
          backendKnob,
        };
      }
      if (profileNm !== undefined) {
        // Linked sibling bundle: trust the workspace-internal realpath only
        // when the profile's node_modules resolves the same package file.
        // The anchor sits inside the profile's node_modules, so its
        // resolution walk never touches workspace-internal node_modules.
        try {
          if (isInsideWorkspace(candidate, realpathSync(cwd))) {
            const viaProfile = createRequire(join(profileNm, 'dsh-chain-anchor.js')).resolve(spec);
            // Hand off the profile-symlink invocation form, not the workspace
            // realpath: the chained runner re-resolves its own onward chain
            // (nuget-access -> nvrun) from process.argv[1], and only the
            // symlink form keeps the profile's node_modules visible to it.
            if (realpathSync(viaProfile) === candidate) {
              return { path: profileFormOf(profileNm, spec, candidate), backendKnob };
            }
          }
        } catch {
          // not installed in the profile's node_modules either
        }
      }
    }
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
 * Execute one provider argv with the desktop session environment injected.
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
  const plan = readPlan(env);
  const session = executePlan(env, plan);
  const bwrapArgs = extendedBwrapArgs(profile, session.binds);
  // The transport names are plumbing between host and runner, not part of
  // the session environment: the confined command sees only the validated
  // copies below, never a stale ambient value.
  const childEnv = { ...env };
  for (const [, name] of DIRECT_ENV_VARS) delete childEnv[name];
  Object.assign(childEnv, session.env);

  const chained = resolveChainedRunner(env, cwd);
  if (chained !== undefined) {
    // Deliberately silent: per-command stderr notes leak profile layout and
    // pollute command output. The chained runner re-parses the full argv
    // (including the session binds added here) and layers its own grants on
    // top, and copies the environment through, so every grant set survives.
    const chainEnv = { ...childEnv };
    if (
      chained.backendKnob !== '' &&
      env.DSH_LINUX_DESKTOP_RUNNER !== undefined &&
      (env.DSH_LINUX_DESKTOP_RUNNER === 'bwrap' || env.DSH_LINUX_DESKTOP_RUNNER === 'landlock')
    ) {
      chainEnv[chained.backendKnob] = env.DSH_LINUX_DESKTOP_RUNNER;
    }
    return spawnRunner(process.execPath, [chained.path, ...bwrapArgs, '--', ...profile.command], chainEnv, cwd);
  }

  const mode =
    env.DSH_LINUX_DESKTOP_RUNNER === 'bwrap' || env.DSH_LINUX_DESKTOP_RUNNER === 'landlock'
      ? env.DSH_LINUX_DESKTOP_RUNNER
      : 'auto';
  let selected;
  if (mode === 'landlock') {
    const exe = await resolveLandlock(env, cwd);
    if (exe === undefined) {
      throw new RunnerError('LANDLOCK_UNAVAILABLE', 'no landlock-run initiator found');
    }
    selected = { backend: 'landlock', exe };
  } else {
    const exe = resolveExecutable('bwrap', 'DSH_LINUX_DESKTOP_BWRAP', BWRAP_CANDIDATES, env, cwd);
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
      : landlockArgv(profile, session.binds);
  const probeProfile = { ...profile, command: probeCommand() };
  const probeArgs =
    selected.backend === 'bwrap'
      ? [...bwrapArgs, '--', ...probeProfile.command]
      : landlockArgv(probeProfile, session.binds);
  preflightRunner(
    selected.backend === 'bwrap' ? 'BWRAP_UNAVAILABLE' : 'LANDLOCK_UNAVAILABLE',
    selected.backend,
    selected.exe,
    probeArgs,
    env,
    cwd,
  );
  return spawnRunner(selected.exe, args, childEnv, cwd);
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
