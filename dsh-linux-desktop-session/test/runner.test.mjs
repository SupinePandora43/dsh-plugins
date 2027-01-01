/**
 * runner.js — the sandbox runner's plan reading and injection, observed
 * end-to-end through a fake chained runner (the real confinement binaries are
 * never touched: the chain knob short-circuits bwrap/landlock resolution).
 *
 * The runner re-validates against the REAL filesystem, so these tests build
 * real fixtures in a temporary root: a runtime dir with live unix sockets
 * (wayland-0, bus), a real cookie file, real bridge files, and one X11
 * socket in /tmp/.X11-unix (the runner hardcodes that directory) created and
 * removed around the run.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, existsSync, statSync, accessSync, unlinkSync } from 'node:fs';
import * as osConstants from 'node:constants';
import { join } from 'node:path';
import { runRunner, RunnerError } from '../runner.js';
import { makeRunnerHarness, makeTmpRoot, listenUnix, cookieBuffer, captureStderr, UID } from './helpers.mjs';

const tmpRoot = makeTmpRoot('lds-runner-');
const rt = join(tmpRoot, 'rt');
const rt2 = join(tmpRoot, 'rt2');
const cookiePath = join(rt, 'xauth_a');
const X11_DIR = '/tmp/.X11-unix';
const X98 = join(X11_DIR, 'X98');

const harness = makeRunnerHarness(tmpRoot);
const servers = [];
let bridgeSeq = 0;

/** Write one bridge file and return its path (override via DSH_LINUX_DESKTOP_BRIDGE). */
const writeBridge = (bridge) => {
  const path = join(tmpRoot, `bridge-${(bridgeSeq += 1)}.json`);
  writeFileSync(path, JSON.stringify(bridge));
  return path;
};

/** Whether the real /run/user/<uid> of this process is usable — the runner
 *  derives that path from a stored sessionUid, which only holds on a machine
 *  with a live session for the test uid. */
const realRuntimeUsable = (() => {
  const candidate = `/run/user/${UID}`;
  try {
    const stats = statSync(candidate);
    if (!stats.isDirectory() || stats.uid !== UID) return false;
    accessSync(candidate, osConstants.R_OK);
    return true;
  } catch {
    return false;
  }
})();

before(async () => {
  mkdirSync(rt, { recursive: true });
  mkdirSync(rt2, { recursive: true });
  servers.push(await listenUnix(join(rt, 'wayland-0')));
  servers.push(await listenUnix(join(rt, 'bus')));
  writeFileSync(cookiePath, cookieBuffer(98));
  // The runner hardcodes /tmp/.X11-unix: create the test display there and
  // remove it in the after hook. High number, short lifetime — no real X
  // server claims :98 in a test window.
  mkdirSync(X11_DIR, { recursive: true });
  servers.push(await listenUnix(X98));
});

after(() => {
  for (const server of servers) server.close();
  rmSync(tmpRoot, { recursive: true, force: true });
  try { unlinkSync(X98); } catch { /* gone with its server */ }
});

test('a bridge plan injects the full session environment and its binds', async () => {
  const bridge = writeBridge({
    sessionUid: String(UID),
    pinnedRuntimeDir: rt,
    waylandDisplay: 'wayland-0',
    dbusAddress: `unix:path=${rt}/bus`,
    DISPLAY: ':98',
    XAUTHORITY: cookiePath,
  });
  const { code, env, argv } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge });
  assert.equal(code, 0);
  assert.equal(env.XDG_RUNTIME_DIR, rt);
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${rt}/bus`);
  assert.equal(env.DISPLAY, ':98');
  assert.equal(env.XAUTHORITY, cookiePath);
  // The runtime dir and the X11 socket dir join the profile as rw binds.
  assert.ok(argv.includes(rt), argv.join(' '));
  assert.ok(argv.includes(X11_DIR), argv.join(' '));
});

test('direct env names win over a bridge file with conflicting values', async () => {
  const bridge = writeBridge({ sessionUid: String(UID), pinnedRuntimeDir: rt, waylandDisplay: 'wayland-99' });
  const { env } = await harness.run({
    DSH_LINUX_DESKTOP_BRIDGE: bridge,
    XDG_RUNTIME_DIR: rt,
    WAYLAND_DISPLAY: 'wayland-0',
  });
  assert.equal(env.XDG_RUNTIME_DIR, rt);
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
});

test('direct env names win over a missing bridge file', async () => {
  const { env } = await harness.run({
    DSH_LINUX_DESKTOP_BRIDGE: join(tmpRoot, 'no-such-bridge.json'),
    XDG_RUNTIME_DIR: rt,
    WAYLAND_DISPLAY: 'wayland-0',
  });
  assert.equal(env.XDG_RUNTIME_DIR, rt);
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
});

test('direct env names win over a malformed bridge file', async () => {
  const path = writeBridge({});
  writeFileSync(path, '{ not json');
  const { env } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: path, WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: rt });
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
  assert.equal(env.XDG_RUNTIME_DIR, rt);
});

test('a whitespace-only env name is not a transport source; the file is consulted', async () => {
  const bridge = writeBridge({ sessionUid: String(UID), pinnedRuntimeDir: rt, waylandDisplay: 'wayland-0' });
  const { env } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge, WAYLAND_DISPLAY: ' ' });
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
  assert.equal(env.XDG_RUNTIME_DIR, rt);
});

test('a runtime-dir knob beats the env transport value', async () => {
  const { env } = await harness.run({
    XDG_RUNTIME_DIR: rt,
    WAYLAND_DISPLAY: 'wayland-0',
    DSH_LINUX_DESKTOP_RUNTIME_DIR: rt2,
  });
  assert.equal(env.XDG_RUNTIME_DIR, rt2);
});

test('no plan source is a plain passthrough', async () => {
  const { env, argv } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: join(tmpRoot, 'absent.json') });
  for (const name of ['WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'XAUTHORITY']) {
    assert.equal(env[name], null, name);
  }
  assert.ok(!argv.includes(rt), argv.join(' '));
});

test('a session without Wayland injects the rest, and nothing Wayland-ish', async () => {
  const bridge = writeBridge({
    sessionUid: String(UID),
    pinnedRuntimeDir: rt,
    dbusAddress: `unix:path=${rt}/bus`,
  });
  const { env } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge });
  assert.equal(env.XDG_RUNTIME_DIR, rt);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${rt}/bus`);
  assert.equal(env.WAYLAND_DISPLAY, null);
});

test('a stale stored Wayland socket is omitted with a note', async () => {
  const bridge = writeBridge({ sessionUid: String(UID), pinnedRuntimeDir: rt, waylandDisplay: 'wayland-99' });
  const { result: { env }, text } = await captureStderr(() => harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge }));
  assert.equal(env.WAYLAND_DISPLAY, null);
  assert.ok(text.includes('dsh-linux-desktop-session note:'), text);
  assert.ok(text.includes('wayland-99'), text);
});

test('stale ambient direct names never reach the confined command', async () => {
  const { result: { env }, text } = await captureStderr(() => harness.run({
    XDG_RUNTIME_DIR: join(tmpRoot, 'gone'),
    WAYLAND_DISPLAY: 'wayland-99',
  }));
  // Both names were stripped and nothing validated replaced them.
  assert.equal(env.XDG_RUNTIME_DIR, null);
  assert.equal(env.WAYLAND_DISPLAY, null);
  assert.ok(text.includes('no longer exists'), text);
});

test('the disable knob suppresses injection entirely', async () => {
  const base = { XDG_RUNTIME_DIR: rt, WAYLAND_DISPLAY: 'wayland-0' };
  const disabled = await harness.run({ ...base, DSH_LINUX_DESKTOP_SESSION_DISABLE: 'yes' });
  assert.equal(disabled.env.XDG_RUNTIME_DIR, null);
  assert.equal(disabled.env.WAYLAND_DISPLAY, null);
  // A non-affirmative value leaves injection alone.
  const enabled = await harness.run({ ...base, DSH_LINUX_DESKTOP_SESSION_DISABLE: 'no' });
  assert.equal(enabled.env.XDG_RUNTIME_DIR, rt);
});

test('a stored session uid derives /run/user/<uid> when no runtime dir is stored', async () => {
  // uid 999999 has no readable runtime dir: noted, nothing injected.
  const bridge = writeBridge({ sessionUid: '999999' });
  const { result: { env }, text } = await captureStderr(() => harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge }));
  assert.equal(env.XDG_RUNTIME_DIR, null);
  assert.ok(text.includes('no readable runtime dir'), text);
});

test(
  'a live session uid derives its real /run/user/<uid>',
  { skip: realRuntimeUsable ? false : 'no live /run/user/<uid> for the test uid' },
  async () => {
    const bridge = writeBridge({ sessionUid: String(UID), waylandDisplay: '' });
    const { env } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge });
    assert.equal(env.XDG_RUNTIME_DIR, `/run/user/${UID}`);
  },
);

test('legacy bridge shapes map onto the plan (pinned names, dbus derivation)', async () => {
  const bridge = writeBridge({
    sessionUid: String(UID),
    pinnedWaylandDisplay: 'wayland-0',
    pinnedRuntimeDir: rt,
    dbus: true,
  });
  const { env } = await harness.run({ DSH_LINUX_DESKTOP_BRIDGE: bridge });
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
  assert.equal(env.XDG_RUNTIME_DIR, rt);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${rt}/bus`);
});

test('an ambient PULSE_SERVER flows through the inherited environment untouched', async () => {
  const { env } = await harness.run({ PULSE_SERVER: 'unix:/run/user/1000/pulse/native' });
  assert.equal(env.PULSE_SERVER, 'unix:/run/user/1000/pulse/native');
});

test('a relative chain-runner knob is rejected as untrusted', async () => {
  await assert.rejects(
    runRunner(
      ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--unshare-pid', '--die-with-parent', '--', 'true'],
      { PATH: process.env.PATH, DSH_LINUX_DESKTOP_CHAIN_RUNNER: 'relative-runner.cjs' },
      process.cwd(),
    ),
    (error) => error instanceof RunnerError && error.code === 'CHAIN_UNTRUSTED',
  );
});

test('a chain runner inside the workspace cwd is not trusted', async () => {
  // The fake chain script sits in tmpRoot; passing tmpRoot as the workspace
  // cwd makes it workspace-internal, which the plain rule never trusts.
  await assert.rejects(
    runRunner(
      ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--unshare-pid', '--die-with-parent', '--', 'true'],
      { PATH: process.env.PATH, DSH_LINUX_DESKTOP_CHAIN_RUNNER: harness.chainRunner },
      tmpRoot,
    ),
    (error) => error instanceof RunnerError && error.code === 'CHAIN_UNAVAILABLE',
  );
});

test('a provider argv without the command separator fails as PROFILE_SEPARATOR', async () => {
  await assert.rejects(
    runRunner(['--ro-bind', '/', '/', '--dev', '/dev'], { PATH: process.env.PATH }, process.cwd()),
    (error) => error instanceof RunnerError && error.code === 'PROFILE_SEPARATOR',
  );
});

test('an incomplete provider profile fails as PROFILE_INCOMPLETE', async () => {
  // --unshare-pid missing: the profile is incomplete, rejected before any
  // backend resolution.
  await assert.rejects(
    runRunner(
      ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--die-with-parent', '--', 'true'],
      { PATH: process.env.PATH },
      process.cwd(),
    ),
    (error) => error instanceof RunnerError && error.code === 'PROFILE_INCOMPLETE',
  );
});