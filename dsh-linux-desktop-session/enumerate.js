/**
 * Live desktop-session enumeration for this bundle's settings page.
 *
 * The Web GUI settings page (client.js) offers a dropdown of the users with a
 * live desktop session, per user its Wayland sockets and the X11 displays its
 * servers own. Only the host can see that state, so this module reads it from
 * the filesystem:
 *
 *   - candidate users come from /etc/passwd: numeric uid >= 1000, below the
 *     nobody/nogroup boundary, and a real shell (nologin/false/sync excluded);
 *   - a user has a live session when /run/user/<uid> exists, is a directory
 *     this process can read, and holds at least one live `wayland-<n>` socket
 *     or the session bus socket `bus`;
 *   - another user's runtime dir is mode 0700, so it is reachable only when
 *     this process runs as that user or as root — an unreachable user is
 *     simply never offered, so the dropdown cannot suggest a dead choice;
 *   - the X11 side works the same way through socket ownership: every live
 *     `/tmp/.X11-unix/X<n>` socket is owned by the uid running that X server
 *     (XWayland included), so a display is offered to exactly the session
 *     user whose server owns it — a display manager's or root's server is
 *     never offered to a regular user.
 *
 * Pure and side-effect free by default; every filesystem entry point is
 * injectable (`options.fs`) so tests can drive it with a fake tree. The
 * runner (runner.js) does not import this module — it never discovers at
 * all anymore; it injects the plan the host half resolved (discover.js) into
 * the bridge file. This module exists for the settings UI only.
 */
import { accessSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as osConstants from 'node:constants';
import { join } from 'node:path';

/** uid bounds of "real" users: at least 1000, below the nobody/nogroup id. */
const MIN_USER_UID = 1000;
const MAX_USER_UID = 65534;

/** Shells that mark an account as non-interactive (no desktop session possible). */
const NON_INTERACTIVE_SHELLS = new Set([
  '/usr/sbin/nologin',
  '/sbin/nologin',
  '/bin/false',
  '/usr/bin/false',
  '/bin/sync',
]);

const REAL_FS = { accessSync, lstatSync, readdirSync, readFileSync, statSync };

/** Matches an X11 server socket name; the capture is the display number. */
const X11_SOCKET_NAME = /^X(\d+)$/;

/**
 * @param {import('node:fs')} fs
 * @param {string} path
 * @returns {boolean} true when `path` is an existing directory
 */
function isDirectory(fs, path) {
  try {
    return fs.statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {import('node:fs')} fs
 * @param {string} path
 * @returns {boolean} true when `path` is an existing unix domain socket
 */
function isSocket(fs, path) {
  try {
    return fs.lstatSync(path).isSocket();
  } catch {
    return false;
  }
}

/**
 * @param {import('node:fs')} fs
 * @param {string} path
 * @returns {boolean} true when this process may read `path`
 */
function isReadable(fs, path) {
  try {
    fs.accessSync(path, osConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse the candidate users out of an /etc/passwd-shaped text: numeric uid in
 * the real-user range with an interactive shell, deduplicated by uid and
 * sorted ascending.
 * @param {string} text
 * @returns {{ uid: number, name: string }[]}
 */
export function parsePasswdUsers(text) {
  const users = [];
  const seen = new Set();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const fields = trimmed.split(':');
    if (fields.length < 7) continue;
    const name = fields[0];
    const uidText = fields[2];
    const shell = fields[6];
    if (!/^\d+$/.test(uidText)) continue;
    const uid = Number(uidText);
    if (uid < MIN_USER_UID || uid >= MAX_USER_UID) continue;
    if (NON_INTERACTIVE_SHELLS.has(shell)) continue;
    if (seen.has(uid)) continue;
    seen.add(uid);
    users.push({ uid, name });
  }
  users.sort((a, b) => a.uid - b.uid);
  return users;
}

/**
 * The live X11 displays grouped by the uid owning each server socket: every
 * `/tmp/.X11-unix/X<n>` socket is owned by the uid running that X server
 * (XWayland included), so the settings dropdown can offer a display to
 * exactly the session user whose server owns it. Ascending within each uid.
 * @param {object} fs
 * @param {string} x11SocketDir
 * @returns {Map<number, string[]>}
 */
function x11DisplaysByUid(fs, x11SocketDir) {
  /** @type {Map<number, string[]>} */
  const byUid = new Map();
  try {
    for (const name of fs.readdirSync(x11SocketDir)) {
      const match = X11_SOCKET_NAME.exec(name);
      if (match === null) continue;
      const path = join(x11SocketDir, name);
      if (!isSocket(fs, path)) continue;
      let owner;
      try {
        owner = fs.statSync(path).uid;
      } catch {
        continue;
      }
      const list = byUid.get(owner) ?? [];
      list.push(`:${match[1]}`);
      byUid.set(owner, list);
    }
  } catch {
    // no X11 socket dir (or unreadable): no displays to offer
  }
  for (const list of byUid.values()) {
    list.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  }
  return byUid;
}

/**
 * Enumerate the users with a live desktop session on this machine.
 * @param {object} [options]
 * @param {import('node:fs')} [options.fs] filesystem entry points (defaults to node:fs)
 * @param {string} [options.passwdPath] defaults to /etc/passwd
 * @param {string} [options.runUserRoot] defaults to /run/user
 * @param {string} [options.x11SocketDir] defaults to /tmp/.X11-unix
 * @returns {{ currentUid: number, users: { uid: number, name: string, runtimeDir: string, wayland: string[], hasBus: boolean, x11: string[] }[] }}
 */
export function enumerateSessions(options = {}) {
  const fs = options.fs ?? REAL_FS;
  const passwdPath = options.passwdPath ?? '/etc/passwd';
  const runUserRoot = options.runUserRoot ?? '/run/user';
  const x11SocketDir = options.x11SocketDir ?? '/tmp/.X11-unix';
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : -1;
  let text = '';
  try {
    text = fs.readFileSync(passwdPath, 'utf8');
  } catch {
    text = '';
  }
  const x11ByUid = x11DisplaysByUid(fs, x11SocketDir);
  const users = [];
  for (const { uid, name } of parsePasswdUsers(text)) {
    const runtimeDir = join(runUserRoot, String(uid));
    if (!isDirectory(fs, runtimeDir) || !isReadable(fs, runtimeDir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(runtimeDir);
    } catch {
      continue;
    }
    const wayland = entries
      .filter((entry) => /^wayland-\d+$/.test(entry) && isSocket(fs, join(runtimeDir, entry)))
      .sort((a, b) => Number(a.slice('wayland-'.length)) - Number(b.slice('wayland-'.length)));
    const hasBus = isSocket(fs, join(runtimeDir, 'bus'));
    if (wayland.length === 0 && !hasBus) continue;
    users.push({ uid, name, runtimeDir, wayland, hasBus, x11: x11ByUid.get(uid) ?? [] });
  }
  return { currentUid, users };
}