/**
 * index.js host half — the settings plumbing: coerceSettings (row config ->
 * settings shape), buildBridge (plan -> bridge-file shape), projectHostEnv
 * (exact-ownership environment projection), and writeBridgeFile (the commit
 * path both feed: bridge file + host-env projection, change detection).
 *
 * writeBridgeFile runs against real temporary files with an overridden path;
 * plan resolution runs through the injectable fs (planFs). Note that
 * writeBridgeFile does not forward an env to discover.js — the X11 env
 * branch reads process.env — so the before/after hooks isolate DISPLAY /
 * XAUTHORITY for the tests that assert the auto X11 scan.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { coerceSettings, buildBridge, projectHostEnv, writeBridgeFile } from '../index.js';
import { makeFakeFs, cookieBuffer, makeTmpRoot, UID } from './helpers.mjs';

const RT = `/run/user/${UID}`;
const FULL_PLAN = {
  sessionUid: String(UID),
  runtimeDir: RT,
  waylandDisplay: 'wayland-1',
  dbusAddress: `unix:path=${RT}/bus`,
  display: ':1',
  xauthority: `${RT}/xauth_a`,
};

// The auto X11 scan in these tests: live sockets X0/X1 in the fake's view
// of /tmp/.X11-unix (writeBridgeFile does not forward x11SocketDir, so the
// fake must declare the real path), cookie covering display 1.
const PLAN_FS = makeFakeFs({
  dirs: {
    [RT]: { uid: UID, entries: ['wayland-1', 'bus', 'xauth_a'] },
    '/run/user': { entries: [String(UID)] },
    '/tmp/.X11-unix': { entries: ['X0', 'X1'] },
  },
  sockets: {
    [`${RT}/wayland-1`]: UID,
    [`${RT}/bus`]: UID,
    '/tmp/.X11-unix/X1': UID,
  },
  files: { [`${RT}/xauth_a`]: { bytes: cookieBuffer(1), mtimeMs: 1 } },
});

let tmpRoot;
let bridgeSeq = 0;
const savedEnv = {};

before(() => {
  tmpRoot = makeTmpRoot('lds-settings-');
  savedEnv.DISPLAY = process.env.DISPLAY;
  savedEnv.XAUTHORITY = process.env.XAUTHORITY;
  delete process.env.DISPLAY;
  delete process.env.XAUTHORITY;
});

after(() => {
  if (savedEnv.DISPLAY !== undefined) process.env.DISPLAY = savedEnv.DISPLAY;
  if (savedEnv.XAUTHORITY !== undefined) process.env.XAUTHORITY = savedEnv.XAUTHORITY;
  rmSync(tmpRoot, { recursive: true, force: true });
});

/** A fresh bridge path per test, so commits never see each other's files. */
const freshBridgePath = () => join(tmpRoot, `bridge-${(bridgeSeq += 1)}.json`);

test('coerceSettings: defaults with no warnings', () => {
  const { settings, warnings } = coerceSettings({});
  assert.deepEqual(settings, {
    sessionUid: '', waylandDisplay: '', display: '',
    dbus: true, injectX11: true, hostEnv: true,
  });
  assert.deepEqual(warnings, []);
});

test('coerceSettings: valid values pass through, strings trimmed', () => {
  const { settings, warnings } = coerceSettings({
    sessionUid: ' 1000 ', waylandDisplay: 'wayland-1', display: ':2',
    dbus: false, injectX11: false, hostEnv: false,
  });
  assert.deepEqual(settings, {
    sessionUid: '1000', waylandDisplay: 'wayland-1', display: ':2',
    dbus: false, injectX11: false, hostEnv: false,
  });
  assert.deepEqual(warnings, []);
});

test('coerceSettings: malformed values coerce to defaults with warnings', () => {
  const { settings, warnings } = coerceSettings({
    sessionUid: 'abc', waylandDisplay: 'x11', display: 'X1',
    dbus: 'yes', injectX11: 1, hostEnv: 'off',
  });
  assert.deepEqual(settings, {
    sessionUid: '', waylandDisplay: '', display: '',
    dbus: true, injectX11: true, hostEnv: true,
  });
  assert.equal(warnings.length, 6);
});

test('coerceSettings: absent (undefined/null) fields are not malformed', () => {
  const { settings, warnings } = coerceSettings({ sessionUid: null, display: undefined, hostEnv: null });
  assert.equal(settings.sessionUid, '');
  assert.equal(settings.display, '');
  assert.equal(settings.hostEnv, true);
  assert.deepEqual(warnings, []);
});

test('coerceSettings: cordis-style refs are read through .get()', () => {
  const ref = (value) => ({ get: () => value });
  const { settings } = coerceSettings({
    sessionUid: ref('1000'), waylandDisplay: ref('wayland-2'), display: ref(':1'),
    dbus: ref(false), injectX11: ref(true), hostEnv: ref(false),
  });
  assert.deepEqual(settings, {
    sessionUid: '1000', waylandDisplay: 'wayland-2', display: ':1',
    dbus: false, injectX11: true, hostEnv: false,
  });
});

test('coerceSettings: a legacy envTransport key is silently ignored', () => {
  const { settings, warnings } = coerceSettings({ envTransport: true, display: ':1' });
  assert.equal('envTransport' in settings, false);
  assert.equal(settings.display, ':1');
  assert.deepEqual(warnings, []);
});

test('buildBridge: sessionUid always present, empty plan fields leave no trace', () => {
  assert.deepEqual(buildBridge(FULL_PLAN), {
    sessionUid: String(UID),
    waylandDisplay: 'wayland-1',
    dbusAddress: `unix:path=${RT}/bus`,
    DISPLAY: ':1',
    XAUTHORITY: `${RT}/xauth_a`,
  });
  assert.deepEqual(buildBridge({ ...FULL_PLAN, waylandDisplay: '', display: '', xauthority: '' }), {
    sessionUid: String(UID),
    dbusAddress: `unix:path=${RT}/bus`,
  });
});

test('projectHostEnv: projects non-empty fields and tracks exact ownership', () => {
  const env = {};
  const projected = new Set();
  assert.equal(projectHostEnv(FULL_PLAN, true, env, projected), true);
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-1');
  assert.equal(env.XDG_RUNTIME_DIR, RT);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${RT}/bus`);
  assert.equal(env.DISPLAY, ':1');
  assert.equal(env.XAUTHORITY, `${RT}/xauth_a`);
  assert.equal(projected.size, 5);
  // An identical second pass changes nothing.
  assert.equal(projectHostEnv(FULL_PLAN, true, env, projected), false);
});

test('projectHostEnv: a value the environment already carried is never owned', () => {
  const env = { WAYLAND_DISPLAY: 'wayland-1' };
  const projected = new Set();
  // The name is already correct: not written, not owned, no change.
  assert.equal(projectHostEnv(FULL_PLAN, true, env, projected), true); // the other four change
  assert.equal(projected.has('WAYLAND_DISPLAY'), false);
  // Disabling removes exactly the owned names; the pre-existing one stays.
  assert.equal(projectHostEnv(FULL_PLAN, false, env, projected), true);
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-1');
  assert.equal(env.XDG_RUNTIME_DIR, undefined);
  assert.equal(projected.size, 0);
});

test('projectHostEnv: an empty plan field unprojects the name it owned', () => {
  const env = {};
  const projected = new Set();
  projectHostEnv(FULL_PLAN, true, env, projected);
  // The session loses Wayland (e.g. a compositor crash): the plan field is
  // empty, so the owned name is removed and the rest stays.
  const changed = projectHostEnv({ ...FULL_PLAN, waylandDisplay: '' }, true, env, projected);
  assert.equal(changed, true);
  assert.equal(env.WAYLAND_DISPLAY, undefined);
  assert.equal(env.XDG_RUNTIME_DIR, RT);
  assert.equal(projected.has('WAYLAND_DISPLAY'), false);
  assert.equal(projected.size, 4);
});

test('writeBridgeFile: writes the bridge (0600) and projects the host environment', () => {
  const path = freshBridgePath();
  const env = {};
  const projected = new Set();
  const result = writeBridgeFile({}, { path, planFs: PLAN_FS, env, projected });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.changed, true);
  assert.equal(result.hostEnvChanged, true);
  assert.equal('transport' in result, false);
  const content = readFileSync(path, 'utf8');
  assert.equal(content, `${JSON.stringify({
    sessionUid: String(UID),
    waylandDisplay: 'wayland-1',
    dbusAddress: `unix:path=${RT}/bus`,
    DISPLAY: ':1',
    XAUTHORITY: `${RT}/xauth_a`,
  }, null, 2)}\n`);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-1');
  assert.equal(env.XDG_RUNTIME_DIR, RT);
  assert.equal(env.DISPLAY, ':1');
  assert.equal(env.XAUTHORITY, `${RT}/xauth_a`);
  assert.equal(projected.size, 5);
});

test('writeBridgeFile: an identical commit changes nothing', () => {
  const path = freshBridgePath();
  const env = {};
  const projected = new Set();
  const first = writeBridgeFile({}, { path, planFs: PLAN_FS, env, projected });
  assert.equal(first.changed, true);
  const before = readFileSync(path, 'utf8');
  const second = writeBridgeFile({}, { path, planFs: PLAN_FS, env, projected });
  assert.equal(second.changed, false);
  assert.equal(second.hostEnvChanged, false);
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('writeBridgeFile: hostEnv off unprojects exactly what it wrote', () => {
  const path = freshBridgePath();
  const env = {};
  const projected = new Set();
  writeBridgeFile({}, { path, planFs: PLAN_FS, env, projected });
  const result = writeBridgeFile({ hostEnv: false }, { path, planFs: PLAN_FS, env, projected });
  // The bridge content is unchanged by the toggle: only the projection moves.
  assert.equal(result.changed, false);
  assert.equal(result.hostEnvChanged, true);
  for (const name of ['WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'XAUTHORITY']) {
    assert.equal(env[name], undefined, name);
  }
  assert.equal(projected.size, 0);
});

test('writeBridgeFile: a session without Wayland omits the key and unprojects the name', () => {
  const path = freshBridgePath();
  const env = {};
  const projected = new Set();
  writeBridgeFile({}, { path, planFs: PLAN_FS, env, projected });
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-1');
  // The same session, now with the Wayland socket gone.
  const noWaylandFs = makeFakeFs({
    dirs: {
      [RT]: { uid: UID, entries: ['bus', 'xauth_a'] },
      '/run/user': { entries: [String(UID)] },
      '/tmp/.X11-unix': { entries: ['X0', 'X1'] },
    },
    sockets: {
      [`${RT}/bus`]: UID,
      '/tmp/.X11-unix/X1': UID,
    },
    files: { [`${RT}/xauth_a`]: { bytes: cookieBuffer(1), mtimeMs: 1 } },
  });
  const result = writeBridgeFile({}, { path, planFs: noWaylandFs, env, projected });
  assert.equal(result.changed, true);
  const bridge = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal('waylandDisplay' in bridge, false);
  assert.equal(bridge.sessionUid, String(UID));
  assert.equal(bridge.DISPLAY, ':1');
  // The owned Wayland name is unprojected; the rest of the session stays.
  assert.equal(env.WAYLAND_DISPLAY, undefined);
  assert.equal(env.XDG_RUNTIME_DIR, RT);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${RT}/bus`);
});

test('writeBridgeFile: a malformed display coerces to auto with a warning', () => {
  const path = freshBridgePath();
  const env = {};
  const projected = new Set();
  const result = writeBridgeFile({ display: 'bogus' }, { path, planFs: PLAN_FS, env, projected });
  assert.equal(result.warnings.length, 1);
  assert.ok(result.warnings[0].includes('display'));
  // Auto resolution still lands on the lowest live display the cookie covers.
  const bridge = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(bridge.DISPLAY, ':1');
});