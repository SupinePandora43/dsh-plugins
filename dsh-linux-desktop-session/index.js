/**
 * Host half of the Linux desktop session environment bundle.
 *
 * Two host-plane jobs:
 *
 * 1. Settings bridge. The sandbox runner seam (runner.js) is a separate
 *    process spawned by the sandbox provider with a provider-built
 *    environment, so it cannot see this plugin's cordis row config directly.
 *    The settings page (client.js, on this bundle's Plugins page) and the
 *    auto-generated row form both commit into the running row's volatile
 *    config refs, and every commit — plus activation — resolves the choice
 *    into the concrete session values and projects them — but only when the
 *    resolved values actually differ from what is already projected:
 *
 *      the bridge file   ~/.dsh/linux-desktop-session/config.json
 *                        { sessionUid, waylandDisplay, dbusAddress, DISPLAY, XAUTHORITY }
 *
 *    and, independently, with the `hostEnv` setting (on by default) the
 *    same values under their direct environment-variable names —
 *    WAYLAND_DISPLAY, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, DISPLAY,
 *    XAUTHORITY — into this process's environment. The subprocess service's
 *    scrubbed ambient base carries those names to every sandboxed command's
 *    runner (deliberately not DSH_-prefixed: the scrub strips those — see
 *    dsh-subprocess's scrubbedParentEnv), so runner.js reads them as its
 *    first plan source and re-validates every value before the confined
 *    command sees it; the bridge file is the fallback. User-created
 *    terminals are unconfined by design and inherit the scrubbed host
 *    environment, so a terminal opened after a projection finds the session
 *    the same way a sandboxed command does. Confined commands are unaffected
 *    either way — the runner injects its own validated copies.
 *
 *    The bridge stores resolved environment values, not the user's plugin
 *    configuration: discover.js computes them in the DSH host process (user
 *    ladder, Wayland socket scan, bus socket, X11 display + cookie), and the
 *    runner only re-validates liveness and injects what it finds: `sessionUid`
 *    is always present and a key is written only when the session has that
 *    value; a missing or empty value means "do not inject that variable". A
 *    missing bridge file makes
 *    the runner a plain passthrough, and disabling this row removes the
 *    projections. Both halves compute the file path from
 *    `~/.dsh` — the pure default, never `$DSH_HOME` — via the inlined
 *    `defaultDshHome()` both files carry (the value the official
 *    `@deepseek-ai/dsh-home-paths` returns), so they always agree and a
 *    linked checkout needs no `@deepseek-ai/*` import for the path.
 *    Everything is volatile: no restart on edits.
 *
 * 2. Live enumeration channel. The settings page's dropdowns list what is
 *    actually running on the machine, plus what the automatic choices would
 *    resolve to right now (the `auto (…)` option labels). The host registers the
 *    generic connection RPC channel `/linux-desktop-session` — the same
 *    mechanism the Timeline plugin uses — with one owner-only `enumerate`
 *    method backed by enumerate.js. When the connection service is absent
 *    (headless host) the channel simply never registers and the page shows
 *    its empty state.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { enumerateSessions } from './enumerate.js';
import { resolveSessionPlan } from './discover.js';

export const name = 'linux-desktop-session';

const LOG_TAG = '[linux-desktop-session]';

/** Generic connection RPC channel of the settings page (host half registers it). */
export const CHANNEL = '/linux-desktop-session';
/** The channel's only method: live-session enumeration for the dropdowns. */
export const METHOD_ENUMERATE = 'enumerate';

/**
 * Row configuration. Every field is `volatile`, which is what makes the
 * settings page (and the Plugins-page row form) editable without restarting:
 * writes merge into the profile patch and commit into the running row's
 * config refs live. The schema keeps malformed values out at the edge;
 * `coerceSettings` is the runtime backstop that coerces anything else to
 * the default and warns.
 */
export const Config = z.object({
  /**
   * uid of the user whose desktop session to inject (for example `1000`).
   * Empty resolves the current user's session. Every commit and activation,
   * the host half resolves the session in this process and stores the
   * concrete values in the bridge file; the settings page offers only
   * sessions this process can reach.
   */
  sessionUid: z.string().default('').volatile(),
  /**
   * Wayland socket name to inject (for example `wayland-1`). Empty selects
   * auto: when the host writes the bridge it picks the lowest-numbered live
   * `wayland-<n>` socket in the session's runtime dir, never a hardcoded
   * name.
   */
  waylandDisplay: z.string().default('').volatile(),
  /**
   * X11 display to inject (for example `:1`). Empty selects auto: the host
   * falls back to the host environment's DISPLAY/XAUTHORITY, else the
   * lowest-numbered live display whose number a cookie file covers. The
   * settings page's dropdown offers only displays with a live socket owned
   * by the selected session user. Consulted only when `injectX11` is on.
   */
  display: z.string().default('').volatile(),
  /**
   * Inject the session D-Bus address (`DBUS_SESSION_BUS_ADDRESS`, the `bus`
   * socket of the runtime dir). Off keeps the runtime-dir bind but leaves
   * session-bus clients to their own discovery.
   */
  dbus: z.boolean().default(true).volatile(),
  /**
   * Resolve and inject the X11 side of the session: the XWayland display
   * (`DISPLAY`) and its cookie (`XAUTHORITY`, the `xauth_*` file KWin writes
   * at session start), plus the `/tmp/.X11-unix` bind the runner adds when a
   * display is stored. X11 apps under Wine need both; turn this off for a
   * pure Wayland injection.
   */
  injectX11: z.boolean().default(true).volatile(),
  /**
   * Project the resolved session values into this process's environment as
   * the real variables (WAYLAND_DISPLAY, XDG_RUNTIME_DIR,
   * DBUS_SESSION_BUS_ADDRESS, DISPLAY, XAUTHORITY), independently of the
   * bridge file. Unconfined contexts — user-created terminals, which inherit
   * the scrubbed host environment — then find the session the same way a
   * sandboxed command does. Only terminals opened after the change inherit
   * the values; turning this off (or disabling the row) removes exactly
   * the variables this plugin set.
   */
  hostEnv: z.boolean().default(true).volatile(),
});

/**
 * The default DSH home: `~/.dsh`, unconditionally — the same value the
 * official `@deepseek-ai/dsh-home-paths` `defaultDshHome()` returns,
 * inlined so a linked bundle checkout resolves without depending on it
 * (its source directory has no node_modules of its own). runner.js
 * carries the same function.
 */
function defaultDshHome() {
  return join(homedir(), '.dsh');
}

/** Bridge-file path this plugin writes and runner.js reads: the default
 *  DSH home (`~/.dsh`, unconditionally) plus this bundle's entry. */
function bridgePath() {
  return join(defaultDshHome(), 'linux-desktop-session', 'config.json');
}

/**
 * Read one config field. A volatile field arrives as a cordis Ref — the
 * settings page commits writes into the running row's refs without
 * restarting — while a plain object or direct call hands the value itself.
 * @param {unknown} value
 * @returns {unknown}
 */
function readValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value;
}

/**
 * Coerce the row config onto the settings shape `resolveSessionPlan`
 * consumes. Pure and side-effect free so tests can drive it directly.
 * Anything malformed is coerced to its default (empty = auto, the dbus /
 * X11 / host-env toggles on) and reported through `warnings` instead of
 * failing the commit.
 * @param {Record<string, unknown>} config
 * @returns {{ settings: { sessionUid: string, waylandDisplay: string, display: string, dbus: boolean, injectX11: boolean, hostEnv: boolean }, warnings: string[] }}
 */
export function coerceSettings(config) {
  const warnings = [];
  let sessionUid = readValue(config.sessionUid);
  if (typeof sessionUid !== 'string') {
    // Absent (undefined/null) is not malformed — the schema default fills it.
    if (sessionUid !== undefined && sessionUid !== null) {
      warnings.push('sessionUid is not a string; using the current user');
    }
    sessionUid = '';
  }
  sessionUid = sessionUid.trim();
  if (sessionUid.length > 0 && !/^\d+$/.test(sessionUid)) {
    warnings.push(`sessionUid ${JSON.stringify(sessionUid)} is not a numeric uid; using the current user`);
    sessionUid = '';
  }
  let waylandDisplay = readValue(config.waylandDisplay);
  if (typeof waylandDisplay !== 'string') {
    // Absent (undefined/null) is not malformed — the schema default fills it.
    if (waylandDisplay !== undefined && waylandDisplay !== null) {
      warnings.push('waylandDisplay is not a string; resolving automatically');
    }
    waylandDisplay = '';
  }
  waylandDisplay = waylandDisplay.trim();
  if (waylandDisplay.length > 0 && !/^wayland-\d+$/.test(waylandDisplay)) {
    warnings.push(`waylandDisplay ${JSON.stringify(waylandDisplay)} is not a wayland-<n> socket name; resolving automatically`);
    waylandDisplay = '';
  }
  let display = readValue(config.display);
  if (typeof display !== 'string') {
    // Absent (undefined/null) is not malformed — the schema default fills it.
    if (display !== undefined && display !== null) {
      warnings.push('display is not a string; resolving automatically');
    }
    display = '';
  }
  display = display.trim();
  if (display.length > 0 && !/^:\d+$/.test(display)) {
    warnings.push(`display ${JSON.stringify(display)} is not a :<n> display name; resolving automatically`);
    display = '';
  }
  let dbus = readValue(config.dbus);
  if (typeof dbus !== 'boolean') {
    if (dbus !== undefined && dbus !== null) {
      warnings.push(`dbus is not a boolean (${JSON.stringify(dbus)}); using true`);
    }
    dbus = true;
  }
  let injectX11 = readValue(config.injectX11);
  if (typeof injectX11 !== 'boolean') {
    if (injectX11 !== undefined && injectX11 !== null) {
      warnings.push(`injectX11 is not a boolean (${JSON.stringify(injectX11)}); using true`);
    }
    injectX11 = true;
  }
  let hostEnv = readValue(config.hostEnv);
  if (typeof hostEnv !== 'boolean') {
    if (hostEnv !== undefined && hostEnv !== null) {
      warnings.push(`hostEnv is not a boolean (${JSON.stringify(hostEnv)}); using true`);
    }
    hostEnv = true;
  }
  return { settings: { sessionUid, waylandDisplay, display, dbus, injectX11, hostEnv }, warnings };
}

/**
 * Project the resolved plan onto the bridge shape. `sessionUid` is always
 * present; every other key is written only when the session actually has
 * that value — disabled options leave no trace in the file, and a missing
 * key means "do not inject that variable" to the runner.
 * @param {import('./discover.js').SessionPlan} plan
 * @returns {{ sessionUid: string, waylandDisplay?: string, dbusAddress?: string, DISPLAY?: string, XAUTHORITY?: string }}
 */
export function buildBridge(plan) {
  /** @type {{ sessionUid: string, waylandDisplay?: string, dbusAddress?: string, DISPLAY?: string, XAUTHORITY?: string }} */
  const bridge = { sessionUid: plan.sessionUid };
  if (plan.waylandDisplay !== '') bridge.waylandDisplay = plan.waylandDisplay;
  if (plan.dbusAddress !== '') bridge.dbusAddress = plan.dbusAddress;
  if (plan.display !== '') bridge.DISPLAY = plan.display;
  if (plan.xauthority !== '') bridge.XAUTHORITY = plan.xauthority;
  return bridge;
}

/**
 * The plan fields the host-env projection maps onto environment variables —
 * the same names the runner injects into confined commands. An empty plan
 * field projects nothing (and unprojects the name when this projection
 * owns it).
 */
const HOST_ENV_FIELDS = [
  ['waylandDisplay', 'WAYLAND_DISPLAY'],
  ['runtimeDir', 'XDG_RUNTIME_DIR'],
  ['dbusAddress', 'DBUS_SESSION_BUS_ADDRESS'],
  ['display', 'DISPLAY'],
  ['xauthority', 'XAUTHORITY'],
];

/**
 * Environment variable names the host-env projection wrote so far. The row
 * tracks its own ownership across commits; disposing the row removes
 * exactly these names from the process environment.
 */
const hostEnvProjected = new Set();

/**
 * Project (or unproject) the resolved session values into `env` as the real
 * variables. Ownership is exact: a name this projection actually writes is
 * owned; a name the environment already carried with the same value is not
 * owned and is never removed. Unprojection — the setting off, a disabled
 * option, or a plan field that went empty — removes only the owned names.
 * Mutates `env` and `projected`; returns whether anything changed.
 * @param {import('./discover.js').SessionPlan} plan
 * @param {boolean} enabled the hostEnv setting
 * @param {NodeJS.ProcessEnv} env
 * @param {Set<string>} projected owned names (mutated)
 * @returns {boolean} changed
 */
export function projectHostEnv(plan, enabled, env, projected) {
  /** @type {Map<string, string>} */
  const desired = new Map();
  if (enabled) {
    for (const [field, name] of HOST_ENV_FIELDS) {
      const value = plan[field];
      if (typeof value === 'string' && value !== '') desired.set(name, value);
    }
  }
  let changed = false;
  for (const [name, value] of desired) {
    if (env[name] !== value) {
      env[name] = value;
      projected.add(name);
      changed = true;
    }
  }
  for (const name of [...projected]) {
    if (!desired.has(name)) {
      if (env[name] !== undefined) {
        delete env[name];
        changed = true;
      }
      projected.delete(name);
    }
  }
  return changed;
}

/**
 * Resolve the settings into concrete session values, write them to the
 * bridge file, and — with the `hostEnv` setting on — project the real
 * session variables into the host process environment. A projection that
 * changes nothing touches nothing: identical file content or an identical
 * environment value leaves the process state alone (no mkdir, no temp
 * file, no rename).
 * Returns the coercion warnings, the resolution notes `apply` logs, and
 * whether the bridge file or the host-env projection changed anything;
 * write failures propagate to `apply`, which only logs them — a missing
 * projection makes the runner a plain passthrough.
 * @param {Record<string, unknown>} config
 * @param {{ path?: string, planFs?: typeof import('node:fs'), env?: NodeJS.ProcessEnv, projected?: Set<string> }} [overrides]
 *   test seam: redirect the bridge file, the plan resolution's filesystem,
 *   and the environment (plus the host-env ownership set) the projections
 *   run against.
 * @returns {{ warnings: string[], notes: string[], changed: boolean, hostEnvChanged: boolean }}
 */
export function writeBridgeFile(config, overrides = {}) {
  const { settings, warnings } = coerceSettings(config);
  const { plan, notes } = resolveSessionPlan({ settings, fs: overrides.planFs });
  const bridge = buildBridge(plan);
  const env = overrides.env ?? process.env;
  const path = overrides.path ?? bridgePath();
  const projected = overrides.projected ?? hostEnvProjected;
  const hostEnvChanged = projectHostEnv(plan, settings.hostEnv, env, projected);
  const content = `${JSON.stringify(bridge, null, 2)}\n`;
  let current;
  try {
    current = readFileSync(path, 'utf8');
  } catch {
    current = undefined;
  }
  if (current === content) {
    // Nothing to apply: the file already holds exactly this bridge.
    return { warnings, notes, changed: false, hostEnvChanged };
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, path);
  return { warnings, notes, changed: true, hostEnvChanged };
}

/**
 * Log one bridge write result: coercion warnings and resolution notes.
 * @param {{ logger?: { warn?: (message: string) => void, info?: (message: string) => void } }} ctx
 * @param {{ warnings: string[], notes: string[] }} result the writeBridgeFile result; only the warnings and notes are logged here.
 */
function logBridgeWrite(ctx, result) {
  for (const warning of result.warnings) {
    ctx.logger?.warn?.(`${LOG_TAG} ${warning}`);
  }
  for (const note of result.notes) {
    ctx.logger?.info?.(`${LOG_TAG} ${note}`);
  }
}

export function apply(ctx, config) {
  try {
    const result = writeBridgeFile(config);
    logBridgeWrite(ctx, result);
    if (result.changed) {
      ctx.logger?.info?.(`${LOG_TAG} settings bridge written to ${bridgePath()}`);
    }
    if (result.hostEnvChanged) {
      ctx.logger?.info?.(`${LOG_TAG} session environment projected into the host process environment; terminals opened afterwards inherit it`);
    }
  } catch (error) {
    // A missing or unwritable bridge only costs the injection: the runner
    // stays a plain passthrough. Surface it instead of failing activation.
    ctx.logger?.warn?.(`${LOG_TAG} could not write the settings bridge: ${error instanceof Error ? error.message : String(error)}`);
  }
  ctx.effect(() => {
    const offVolatile = ctx.on('loader/volatile-update', () => {
      try {
        logBridgeWrite(ctx, writeBridgeFile(config));
      } catch (error) {
        ctx.logger?.warn?.(`${LOG_TAG} could not update the settings bridge: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return () => {
      offVolatile();
      // Row disabled: drop the projections so the runner stays a plain
      // passthrough instead of acting on a stale choice: the host-env
      // projection removes exactly the names it wrote.
      for (const variable of hostEnvProjected) delete process.env[variable];
      hostEnvProjected.clear();
      try {
        rmSync(bridgePath(), { force: true });
      } catch {
        // best effort
      }
    };
  });
  // Live enumeration channel for the settings page. `ctx.inject` waits for
  // the connection service and tears the registration down with the row, so
  // a headless host (no web server) simply never offers the channel and the
  // page degrades to its empty state. The handler is owner-only, mirroring
  // the Timeline plugin's channel: the dropdowns are the owner's UI.
  ctx.inject(['connection'], (scope) => {
    scope.connection.rpc.handle(CHANNEL, async (method, payload, signal, peer) => {
      if (peer.principal.kind !== 'owner') {
        return {
          ok: false,
          error: { code: 'linux-desktop-session/forbidden', message: 'Linux desktop session requests require owner access.', details: {} },
        };
      }
      if (method !== METHOD_ENUMERATE) {
        return {
          ok: false,
          error: { code: 'linux-desktop-session/unknown-method', message: `unknown method ${JSON.stringify(method)}`, details: {} },
        };
      }
      try {
        signal.throwIfAborted();
        // The dropdowns' `auto (…)` option labels show what the automatic
        // choices resolve to right now: an all-auto plan resolution is
        // exactly what the host would project with every choice left on
        // auto. The Wayland auto is per selected user — the client derives
        // it from that user's sorted socket list — so it is not in the
        // payload; the session user and the X11 display are host-level.
        const { plan } = resolveSessionPlan({
          settings: { sessionUid: '', waylandDisplay: '', display: '', dbus: true, injectX11: true },
        });
        return {
          ok: true,
          value: {
            ...enumerateSessions(),
            auto: { sessionUid: plan.sessionUid, display: plan.display },
          },
        };
      } catch (error) {
        if (signal.aborted) throw error;
        return {
          ok: false,
          error: {
            code: 'linux-desktop-session/enumerate-failed',
            message: error instanceof Error ? error.message : String(error),
            details: {},
          },
        };
      }
    });
  });
}
