/**
 * Host-side desktop-session resolution for this bundle.
 *
 * The settings bridge file (read by runner.js on every sandboxed command)
 * stores *resolved environment values*, not the user's plugin configuration:
 * the DSH host process — this module, driven by index.js at activation and on
 * every settings commit — computes the concrete values here (session uid,
 * Wayland socket name, D-Bus bus address, X11 display + xauth cookie path),
 * and the runner only re-validates liveness and injects what it finds.
 * Nothing is discovered per command anymore.
 *
 * The resolution runs in the DSH host's context, where /run/user and /tmp are
 * the host's own. Socket and display names are never hardcoded — compositors
 * and X servers pick the first free index (wayland-0/1, :0/:1) and the
 * indices change across relogins and server restarts.
 *
 * Pure and side-effect free; every filesystem access goes through an
 * injectable `fs` so tests can drive it with a fake.
 */
import { accessSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as osConstants from 'node:constants';
import { join } from 'node:path';

/** The real filesystem, used unless a caller injects a fake. */
const REAL_FS = { accessSync, lstatSync, readdirSync, readFileSync, statSync };

const WAYLAND_NAME = /^wayland-(\d+)$/;
const XAUTH_COOKIE_NAME = /^xauth_.+$/;
const X11_SOCKET_NAME = /^X(\d+)$/;

/**
 * @param {object} fs
 * @param {string} path
 * @returns {boolean} true when `path` exists and is a directory
 */
function isDirectory(fs, path) {
  try {
    return fs.statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {object} fs
 * @param {string} path
 * @returns {boolean} true when `path` exists and is a unix domain socket
 */
function isSocket(fs, path) {
  try {
    return fs.lstatSync(path).isSocket();
  } catch {
    return false;
  }
}

/**
 * @param {object} fs
 * @param {string} path
 * @returns {boolean} true when this process can read `path`
 */
function isReadableDirectory(fs, path) {
  try {
    fs.accessSync(path, osConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {object} fs
 * @param {string} path
 * @param {number} uid
 * @returns {boolean} true when `path` is an existing directory owned by `uid`
 *   that this process can read — the runtime dir of a session user, which
 *   another user's 0700 directory only exposes to root
 */
function isReadableSessionDirectory(fs, path, uid) {
  try {
    const stats = fs.statSync(path);
    if (!stats.isDirectory() || stats.uid !== uid) return false;
    fs.accessSync(path, osConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse an X11 authority (xauth) cookie file into the set of display
 * numbers it covers. The layout is the on-disk xauth format as written by
 * the session (verified against KWin's XWayland cookie on 2027.01.01):
 * per entry — family u16be, address length u16be, address bytes, display
 * number u16be, one byte tied to the display number (skipped), data-type
 * name length u16be, name bytes, data length u16be, data bytes. Every read
 * is bounds-checked and the entries must consume the file exactly; anything
 * else reports `ok: false` so the caller falls back to heuristics instead
 * of trusting a partial parse.
 * @param {object} fs
 * @param {string} path
 * @returns {{ ok: boolean, displays: Set<number> }}
 */
export function parseXauthFile(fs, path) {
  const empty = { ok: false, displays: new Set() };
  let bytes;
  try {
    bytes = fs.readFileSync(path);
  } catch {
    return empty;
  }
  const displays = new Set();
  let off = 0;
  try {
    while (off < bytes.length) {
      off += 2; // address family (unused)
      const addressLength = bytes.readUInt16BE(off);
      off += 2 + addressLength;
      displays.add(bytes.readUInt16BE(off));
      off += 2;
      off += 1; // display-number byte (skipped)
      const nameLength = bytes.readUInt16BE(off);
      off += 2 + nameLength;
      const dataLength = bytes.readUInt16BE(off);
      off += 2 + dataLength;
      if (off > bytes.length) throw new RangeError('entry overruns the file');
    }
  } catch {
    return empty;
  }
  return off === bytes.length ? { ok: true, displays } : empty;
}

/**
 * The session's xauth cookie files in the runtime dir, newest first. The
 * name is random per session (`xauth_XXXXXX`, KWin writes one at session
 * start), so it is globbed, never guessed.
 * @param {object} fs
 * @param {string | undefined} runtimeDir
 * @returns {string[]}
 */
function xauthCookieFiles(fs, runtimeDir) {
  if (runtimeDir === undefined) return [];
  /**
   * @param {string} path
   * @returns {number}
   */
  const mtimeOf = (path) => {
    try {
      return fs.statSync(path).mtimeMs;
    } catch {
      return -1;
    }
  };
  try {
    return fs
      .readdirSync(runtimeDir)
      .filter((name) => XAUTH_COOKIE_NAME.test(name))
      .map((name) => join(runtimeDir, name))
      .filter((path) => {
        try {
          return fs.statSync(path).isFile();
        } catch {
          return false;
        }
      })
      .sort((a, b) => mtimeOf(b) - mtimeOf(a));
  } catch {
    return [];
  }
}

/**
 * The X server display numbers with a live socket in the X11 socket dir,
 * ascending. The DSH host process sees the host's /tmp (a unit with
 * PrivateTmp=true would hide it — documented limit).
 * @param {object} fs
 * @param {string} x11SocketDir
 * @returns {number[]}
 */
function x11SocketDisplays(fs, x11SocketDir) {
  try {
    return fs
      .readdirSync(x11SocketDir)
      .map((name) => X11_SOCKET_NAME.exec(name))
      .filter((match) => match !== null)
      .map((match) => Number(match[1]))
      .filter((display) => isSocket(fs, join(x11SocketDir, `X${display}`)))
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/**
 * The resolved desktop-session plan. Every field is an exact value ready to
 * be stored in the bridge file (or, for `runtimeDir`, derived from
 * `sessionUid` by the runner); an empty string means "do not inject this".
 * @typedef {object} SessionPlan
 * @property {string} sessionUid uid whose session the plan describes; '' when
 *   no usable session exists (the runner then stays a plain passthrough)
 * @property {string | undefined} runtimeDir the session's XDG runtime dir;
 *   undefined when no session was resolved (not stored — the runner derives
 *   /run/user/<sessionUid> from the bridge)
 * @property {string} waylandDisplay live Wayland socket name, '' when none
 * @property {string} dbusAddress live `unix:path=…` session-bus address, ''
 *   when the setting is off or no bus socket exists
 * @property {string} display X11 display number string (`:0`), '' when the
 *   setting is off or no X server is present
 * @property {string} xauthority absolute path of the cookie file covering
 *   `display`, '' when unknown
 */

/**
 * Resolve the user's desktop session into the plan the bridge file stores.
 *
 * Runtime dir: the settings user's `/run/user/<uid>` when it exists, is
 * owned by that uid, and is readable by this process; otherwise the host
 * user's; otherwise any readable `/run/user/<other>` directory holding a
 * live Wayland socket. Wayland: the pinned socket name when it is live,
 * else the lowest-numbered live `wayland-<n>` socket. D-Bus:
 * `unix:path=<runtimeDir>/bus` when that socket exists and the setting is
 * on. X11: the settings display when its socket is live; else the host
 * environment's `DISPLAY`/`XAUTHORITY` when present; else the lowest live
 * display whose number a cookie file actually covers (cookie files that do
 * not parse fall back to "any display, newest cookie").
 *
 * @param {object} options
 * @param {{ sessionUid: string, waylandDisplay: string, display: string, dbus: boolean, injectX11: boolean }} options.settings
 *   the coerced settings (index.js `coerceSettings` output)
 * @param {object} [options.fs] filesystem replacement for tests
 * @param {number} [options.uid] host uid (defaults to process.getuid())
 * @param {string} [options.runUserRoot] defaults to '/run/user'
 * @param {string} [options.x11SocketDir] defaults to '/tmp/.X11-unix'
 * @param {Record<string, string | undefined>} [options.env] host environment
 *   (defaults to process.env) for the X11 environment branch
 * @returns {{ plan: SessionPlan, notes: string[] }} notes are human-readable
 *   explanations of skipped fallbacks, logged by the host half
 */
export function resolveSessionPlan(options) {
  const {
    settings,
    fs = REAL_FS,
    uid = typeof process.getuid === 'function' ? process.getuid() : -1,
    runUserRoot = '/run/user',
    x11SocketDir = '/tmp/.X11-unix',
    env = process.env,
  } = options;
  const notes = [];

  // 1. Runtime dir + session uid.
  let sessionUid = '';
  let runtimeDir = undefined;
  const pinned = typeof settings.sessionUid === 'string' ? settings.sessionUid.trim() : '';
  /** @type {{ uid: number, pinned: boolean }[]} */
  const candidates = [];
  if (/^\d+$/.test(pinned)) candidates.push({ uid: Number(pinned), pinned: true });
  if (uid >= 0) candidates.push({ uid, pinned: false });
  for (const candidate of candidates) {
    const dir = join(runUserRoot, String(candidate.uid));
    if (isReadableSessionDirectory(fs, dir, candidate.uid)) {
      sessionUid = String(candidate.uid);
      runtimeDir = dir;
      break;
    }
    if (candidate.pinned) {
      notes.push(`pinned session user ${candidate.uid} has no readable runtime dir at ${dir}`);
    }
  }
  if (runtimeDir === undefined) {
    // Scan the other users' runtime dirs for a live Wayland socket. A 0700
    // directory owned by another user is simply not readable here.
    try {
      for (const entry of fs.readdirSync(runUserRoot).sort()) {
        if (!/^\d+$/.test(entry)) continue;
        const dir = join(runUserRoot, entry);
        if (!isDirectory(fs, dir) || !isReadableDirectory(fs, dir)) continue;
        let hasWayland = false;
        try {
          hasWayland = fs
            .readdirSync(dir)
            .some((name) => WAYLAND_NAME.test(name) && isSocket(fs, join(dir, name)));
        } catch {
          // unreadable: not a session this process can use
        }
        if (hasWayland) {
          sessionUid = entry;
          runtimeDir = dir;
          break;
        }
      }
    } catch {
      // /run/user unreadable: no session
    }
  }

  // 2. Wayland display: the pinned name when live, else the lowest-numbered
  //    live wayland-<n> socket. (*.lock files are excluded by the pattern.)
  let waylandDisplay = '';
  if (runtimeDir !== undefined) {
    const wanted = typeof settings.waylandDisplay === 'string' ? settings.waylandDisplay.trim() : '';
    if (wanted.length > 0) {
      if (isSocket(fs, join(runtimeDir, wanted))) waylandDisplay = wanted;
      else notes.push(`configured wayland display ${JSON.stringify(wanted)} is not a live socket in ${runtimeDir}`);
    }
    if (waylandDisplay === '') {
      let found;
      try {
        for (const name of fs.readdirSync(runtimeDir)) {
          const match = WAYLAND_NAME.exec(name);
          if (match === null || !isSocket(fs, join(runtimeDir, name))) continue;
          if (found === undefined || Number(match[1]) < Number(found.index)) {
            found = { index: match[1], name };
          }
        }
      } catch {
        // unreadable: no Wayland display
      }
      if (found !== undefined) waylandDisplay = found.name;
    }
  }

  // 3. Session D-Bus bus: the persistent systemd --user bus socket.
  let dbusAddress = '';
  if (settings.dbus === true && runtimeDir !== undefined) {
    const bus = join(runtimeDir, 'bus');
    if (isSocket(fs, bus)) dbusAddress = `unix:path=${bus}`;
  }

  // 4. X11 side: the settings display when its socket is live; otherwise
  //    the host-environment DISPLAY/XAUTHORITY; otherwise the lowest live
  //    display — each paired with the cookie file covering it.
  let display = '';
  let xauthority = '';
  if (settings.injectX11 === true) {
    const cookies = runtimeDir === undefined ? [] : xauthCookieFiles(fs, runtimeDir);
    /**
     * @param {number} displayNumber
     * @returns {string | undefined} cookie file covering `displayNumber`, else newest
     */
    const cookieFor = (displayNumber) => {
      for (const file of cookies) {
        const parsed = parseXauthFile(fs, file);
        if (parsed.ok && parsed.displays.has(displayNumber)) return file;
      }
      return cookies[0];
    };
    const pinned = typeof settings.display === 'string' ? settings.display.trim() : '';
    const pinnedMatch = /^:(\d+)$/.exec(pinned);
    if (pinnedMatch !== null) {
      if (isSocket(fs, join(x11SocketDir, `X${pinnedMatch[1]}`))) {
        display = pinned;
        const cookie = cookieFor(Number(pinnedMatch[1]));
        if (cookie !== undefined) xauthority = cookie;
      } else {
        notes.push(`configured X11 display ${JSON.stringify(pinned)} has no live socket in ${x11SocketDir}`);
      }
    }
    if (display === '') {
      const envDisplay = typeof env.DISPLAY === 'string' ? env.DISPLAY : '';
      if (envDisplay.length > 0) {
        display = envDisplay;
        const envXauthority = typeof env.XAUTHORITY === 'string' ? env.XAUTHORITY : '';
        if (envXauthority.length > 0) {
          xauthority = envXauthority;
        } else {
          const match = /^:(\d+)$/.exec(envDisplay);
          if (match !== null) {
            const cookie = cookieFor(Number(match[1]));
            if (cookie !== undefined) xauthority = cookie;
          }
        }
      } else {
        const displays = x11SocketDisplays(fs, x11SocketDir);
        if (displays.length > 0) {
          display = `:${displays[0]}`;
          const cookie = cookieFor(displays[0]);
          if (cookie !== undefined) xauthority = cookie;
        }
      }
    }
  }

  return { plan: { sessionUid, runtimeDir, waylandDisplay, dbusAddress, display, xauthority }, notes };
}
