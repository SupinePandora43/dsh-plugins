/**
 * discover.js — the host-process session resolution that produces the
 * values the bridge file stores. Driven entirely through the injectable fs
 * (no real machine state): runtime-dir ladder, Wayland socket choice, bus
 * address, and the X11 display + cookie branches including pinned displays.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSessionPlan, parseXauthFile } from '../discover.js';
import { makeFakeFs, cookieBuffer, UID } from './helpers.mjs';

const RUN_USER_ROOT = '/run/user';
const X11_DIR = '/fakeX';
const RT = `${RUN_USER_ROOT}/${UID}`;
/** Every choice on auto, the shape the enumerate RPC handler resolves for. */
const ALL_AUTO = { sessionUid: '', waylandDisplay: '', display: '', dbus: true, injectX11: true };

/**
 * Resolve with the fake tree wired in: host uid, fake roots, and an empty
 * host environment unless the test provides one (the X11 env branch then
 * stays out of the way).
 * @param {object} fs fake fs
 * @param {object} [settings] coerced-settings overrides
 * @param {Record<string, string | undefined>} [env]
 */
const resolve = (fs, settings = ALL_AUTO, env = {}) =>
  resolveSessionPlan({ settings: { ...ALL_AUTO, ...settings }, fs, uid: UID, runUserRoot: RUN_USER_ROOT, x11SocketDir: X11_DIR, env });

/** A live session of the test user with the given socket/cookie layout. */
function sessionFs({ wayland = ['wayland-1'], bus = true, cookies = {}, displays = [1, 2] } = {}) {
  const entries = [...wayland.map((name) => `${RT}/${name}`)];
  if (bus) entries.push(`${RT}/bus`);
  const sockets = {};
  for (const name of wayland) sockets[`${RT}/${name}`] = UID;
  if (bus) sockets[`${RT}/bus`] = UID;
  for (const display of displays) sockets[`${X11_DIR}/X${display}`] = UID;
  return makeFakeFs({
    dirs: {
      [RT]: { uid: UID, entries: [...wayland, ...(bus ? ['bus'] : []), ...Object.keys(cookies)] },
      [RUN_USER_ROOT]: { entries: [String(UID)] },
      [X11_DIR]: { entries: displays.map((display) => `X${display}`) },
    },
    sockets,
    files: Object.fromEntries(Object.entries(cookies).map(([name, bytes]) => [`${RT}/${name}`, { bytes }])),
  });
}

test('resolves a live session: runtime dir, lowest Wayland socket, bus, display + covering cookie', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(1, 2) } });
  const { plan, notes } = resolve(fs);
  assert.equal(plan.sessionUid, String(UID));
  assert.equal(plan.runtimeDir, RT);
  assert.equal(plan.waylandDisplay, 'wayland-1');
  assert.equal(plan.dbusAddress, `unix:path=${RT}/bus`);
  assert.equal(plan.display, ':1');
  assert.equal(plan.xauthority, `${RT}/xauth_a`);
  assert.deepEqual(notes, []);
});

test('a pinned Wayland socket wins when it is live', () => {
  const fs = sessionFs({ wayland: ['wayland-1', 'wayland-2'], cookies: {} });
  const { plan } = resolve(fs, { waylandDisplay: 'wayland-2' });
  assert.equal(plan.waylandDisplay, 'wayland-2');
});

test('a dead pinned Wayland socket falls back to the lowest live one, with a note', () => {
  const fs = sessionFs({ wayland: ['wayland-1'], cookies: {} });
  const { plan, notes } = resolve(fs, { waylandDisplay: 'wayland-9' });
  assert.equal(plan.waylandDisplay, 'wayland-1');
  assert.ok(notes.some((note) => note.includes('wayland-9') && note.includes('not a live socket')), notes.join('\n'));
});

test('Wayland numbers sort numerically, not lexically (wayland-2 beats wayland-10)', () => {
  const fs = sessionFs({ wayland: ['wayland-10', 'wayland-2'], cookies: {} });
  const { plan } = resolve(fs);
  assert.equal(plan.waylandDisplay, 'wayland-2');
});

test('a pinned display wins and pairs with the cookie covering it', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(1, 2) } });
  const { plan } = resolve(fs, { display: ':2' });
  assert.equal(plan.display, ':2');
  assert.equal(plan.xauthority, `${RT}/xauth_a`);
});

test('a dead pinned display falls back through the env branch to the auto scan, with a note', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(1, 2) } });
  const { plan, notes } = resolve(fs, { display: ':9' });
  assert.equal(plan.display, ':1');
  assert.ok(notes.some((note) => note.includes(':9') && note.includes('no live socket')), notes.join('\n'));
});

test('host-environment DISPLAY and XAUTHORITY win over the socket scan', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(1, 2) } });
  const { plan } = resolve(fs, {}, { DISPLAY: ':2', XAUTHORITY: '/elsewhere/cookie' });
  assert.equal(plan.display, ':2');
  assert.equal(plan.xauthority, '/elsewhere/cookie');
});

test('host-environment DISPLAY without XAUTHORITY pairs a cookie by display number', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(2) } });
  const { plan } = resolve(fs, {}, { DISPLAY: ':2' });
  assert.equal(plan.display, ':2');
  assert.equal(plan.xauthority, `${RT}/xauth_a`);
});

test('an unparseable cookie is skipped; the fallback is the newest cookie file', () => {
  // xauth_newest (mtime 9) does not parse; xauth_old (mtime 1) parses but
  // covers display 2 only, so display :1 has no covering cookie and the
  // documented heuristic (any display, newest cookie) applies.
  const fs = sessionFs({
    cookies: {
      xauth_newest: Buffer.from([0xde, 0xad, 0xbe, 0xef]),
      xauth_old: cookieBuffer(2),
    },
  });
  // Stamp the mtimes the cookie glob sorts by.
  const stat = fs.statSync;
  fs.statSync = (path) => {
    const result = stat(path);
    if (path === `${RT}/xauth_newest`) return { ...result, mtimeMs: 9 };
    if (path === `${RT}/xauth_old`) return { ...result, mtimeMs: 1 };
    return result;
  };
  const { plan } = resolve(fs);
  assert.equal(plan.display, ':1');
  assert.equal(plan.xauthority, `${RT}/xauth_newest`);
});

test('a cookie file that parses but covers another display still falls back to newest', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(2) } });
  const { plan } = resolve(fs);
  // Auto picked display :1 (lowest live); the only cookie covers :2, so the
  // heuristic hands back the newest (only) cookie file rather than nothing.
  assert.equal(plan.display, ':1');
  assert.equal(plan.xauthority, `${RT}/xauth_a`);
});

test('injectX11 off resolves no X11 values at all', () => {
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(1, 2) } });
  const { plan } = resolve(fs, { injectX11: false });
  assert.equal(plan.display, '');
  assert.equal(plan.xauthority, '');
});

test('dbus off resolves no bus address', () => {
  const fs = sessionFs({ cookies: {} });
  const { plan } = resolve(fs, { dbus: false });
  assert.equal(plan.dbusAddress, '');
});

test('a pinned session user without a readable runtime dir falls back to the host user', () => {
  const fs = sessionFs({ cookies: {} });
  const { plan, notes } = resolve(fs, { sessionUid: '999999' });
  assert.equal(plan.sessionUid, String(UID));
  assert.ok(notes.some((note) => note.includes('999999') && note.includes('no readable runtime dir')), notes.join('\n'));
});

test('scans the other runtime dirs for a live Wayland socket when the host dir is not usable', () => {
  const other = String(UID + 1);
  const fs = makeFakeFs({
    dirs: {
      [RUN_USER_ROOT]: { entries: [String(UID), other] },
      // The host user's dir exists but this process may not read it.
      [RT]: { uid: UID, readable: false, entries: [] },
      [`${RUN_USER_ROOT}/${other}`]: { uid: UID + 1, entries: ['wayland-3'] },
    },
    sockets: { [`${RUN_USER_ROOT}/${other}/wayland-3`]: UID + 1 },
  });
  const { plan } = resolve(fs);
  assert.equal(plan.sessionUid, other);
  assert.equal(plan.runtimeDir, `${RUN_USER_ROOT}/${other}`);
  assert.equal(plan.waylandDisplay, 'wayland-3');
});

test('no session anywhere resolves an empty plan', () => {
  const fs = makeFakeFs({ dirs: { [RUN_USER_ROOT]: { entries: [] } } });
  const { plan } = resolve(fs);
  assert.equal(plan.sessionUid, '');
  assert.equal(plan.runtimeDir, undefined);
  assert.equal(plan.waylandDisplay, '');
  assert.equal(plan.dbusAddress, '');
  assert.equal(plan.display, '');
  assert.equal(plan.xauthority, '');
});

test('the all-auto resolution the enumerate payload shows agrees with the full-session plan', () => {
  // The enumerate RPC handler resolves exactly this all-auto plan to fill
  // the dropdowns' `auto (…)` labels; assert the shape it depends on.
  const fs = sessionFs({ cookies: { xauth_a: cookieBuffer(1, 2) } });
  const { plan } = resolveSessionPlan({ settings: ALL_AUTO, fs, uid: UID, runUserRoot: RUN_USER_ROOT, x11SocketDir: X11_DIR, env: {} });
  assert.equal(plan.sessionUid, String(UID));
  assert.equal(plan.display, ':1');
});

test('parseXauthFile parses valid entries and rejects broken files', () => {
  const fs = makeFakeFs({
    files: {
      '/rt/xauth_good': { bytes: cookieBuffer(0, 1) },
      '/rt/xauth_truncated': { bytes: cookieBuffer(0).subarray(0, 10) },
      '/rt/xauth_garbage': { bytes: Buffer.from([0xff, 0xff, 0xff]) },
      '/rt/xauth_empty': { bytes: Buffer.alloc(0) },
    },
  });
  const good = parseXauthFile(fs, '/rt/xauth_good');
  assert.equal(good.ok, true);
  assert.deepEqual([...good.displays].sort((a, b) => a - b), [0, 1]);
  assert.equal(parseXauthFile(fs, '/rt/xauth_truncated').ok, false);
  assert.equal(parseXauthFile(fs, '/rt/xauth_garbage').ok, false);
  // An empty file consumes exactly: ok, with no displays covered.
  const empty = parseXauthFile(fs, '/rt/xauth_empty');
  assert.equal(empty.ok, true);
  assert.equal(empty.displays.size, 0);
  assert.equal(parseXauthFile(fs, '/rt/xauth_missing').ok, false);
});