/**
 * enumerate.js — the live-session enumeration behind the settings dropdowns.
 * Driven through the injectable fs with a synthetic /etc/passwd and runtime
 * tree: user filtering, session liveness, per-user Wayland lists, and the
 * X11 display grouping by socket ownership.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { enumerateSessions, parsePasswdUsers } from '../enumerate.js';
import { makeFakeFs } from './helpers.mjs';

const PASSWD = [
  'root:x:0:0:root:/root:/bin/bash',
  'daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin',
  'supine:x:1000:1000::/home/supine:/bin/bash',
  'other:x:1001:1001::/home/other:/bin/bash',
  'frozen:x:1002:1002::/home/frozen:/usr/sbin/nologin',
  'huge:x:70000:70000::/home/huge:/bin/bash',
].join('\n');

/** Enumerate against a synthetic passwd file and root. */
const enumerate = (fs, options = {}) =>
  enumerateSessions({ fs, passwdPath: '/fake/passwd', runUserRoot: '/run/user', x11SocketDir: '/fakeX', ...options });

const passwdFs = (extra = {}) => makeFakeFs({
  files: { '/fake/passwd': { bytes: PASSWD } },
  ...extra,
});

test('parsePasswdUsers keeps real users with interactive shells, sorted ascending', () => {
  // uid 0 / 1 below the real-user range, nologin shells, and the uid above
  // the nobody boundary are all excluded.
  assert.deepEqual(parsePasswdUsers(PASSWD), [
    { uid: 1000, name: 'supine' },
    { uid: 1001, name: 'other' },
  ]);
});

test('an unreadable or absent passwd file yields no users', () => {
  const fs = makeFakeFs({});
  assert.deepEqual(enumerate(fs).users, []);
});

test('offers users with a live session; skips dead, unreadable, and sessionless dirs', () => {
  const fs = makeFakeFs({
    files: {
      '/fake/passwd': {
        bytes: [
          'supine:x:1000:1000::/home/supine:/bin/bash',
          'other:x:1001:1001::/home/other:/bin/bash',
          'third:x:1003:1003::/home/third:/bin/bash',
        ].join('\n'),
      },
    },
    dirs: {
      '/run/user': { entries: ['1000', '1001', '1003'] },
      '/run/user/1000': { uid: 1000, entries: ['wayland-0', 'bus'] },
      // Another user's 0700 dir this process cannot read: never offered.
      '/run/user/1001': { uid: 1001, readable: false, entries: ['bus'] },
      // A dir with neither a Wayland socket nor the bus: not a session.
      '/run/user/1003': { uid: 1003, entries: ['some-file'] },
    },
    sockets: {
      '/run/user/1000/wayland-0': 1000,
      '/run/user/1000/bus': 1000,
    },
  });
  const { users } = enumerate(fs);
  assert.equal(users.length, 1);
  assert.equal(users[0].uid, 1000);
  assert.equal(users[0].name, 'supine');
  assert.equal(users[0].runtimeDir, '/run/user/1000');
  assert.deepEqual(users[0].wayland, ['wayland-0']);
  assert.equal(users[0].hasBus, true);
});

test('a bus-only session is still offered, with an empty Wayland list', () => {
  const fs = passwdFs({
    dirs: {
      '/run/user': { entries: ['1000'] },
      '/run/user/1000': { uid: 1000, entries: ['bus'] },
    },
    sockets: { '/run/user/1000/bus': 1000 },
  });
  const { users } = enumerate(fs);
  assert.equal(users.length, 1);
  assert.deepEqual(users[0].wayland, []);
  assert.equal(users[0].hasBus, true);
});

test('Wayland lists sort numerically and exclude lock files', () => {
  const fs = passwdFs({
    dirs: {
      '/run/user': { entries: ['1000'] },
      '/run/user/1000': { uid: 1000, entries: ['wayland-10', 'wayland-0.lock', 'wayland-2', 'wayland-0'] },
    },
    sockets: {
      '/run/user/1000/wayland-0': 1000,
      '/run/user/1000/wayland-2': 1000,
      '/run/user/1000/wayland-10': 1000,
    },
  });
  const { users } = enumerate(fs);
  assert.deepEqual(users[0].wayland, ['wayland-0', 'wayland-2', 'wayland-10']);
});

test('groups X11 displays by socket ownership, ascending, excluding non-socket entries', () => {
  const fs = passwdFs({
    dirs: {
      '/run/user': { entries: ['1000', '1001'] },
      '/run/user/1000': { uid: 1000, entries: ['bus'] },
      '/run/user/1001': { uid: 1001, entries: ['bus'] },
      '/fakeX': { entries: ['X0', 'X1', 'X2', 'X10', 'X99.lock', 'notasocket'] },
    },
    sockets: {
      '/run/user/1000/bus': 1000,
      '/run/user/1001/bus': 1001,
      '/fakeX/X0': 0,     // the display manager's / root's server
      '/fakeX/X1': 1000,
      '/fakeX/X2': 1000,
      '/fakeX/X10': 1000,
    },
  });
  const { users } = enumerate(fs);
  const byUid = new Map(users.map((user) => [user.uid, user]));
  // Root-owned X0 is never offered to a regular user; X99.lock and
  // non-socket names are excluded; numbers sort ascending within a uid.
  assert.deepEqual(byUid.get(1000).x11, [':1', ':2', ':10']);
  assert.deepEqual(byUid.get(1001).x11, []);
});

test('a missing X11 socket dir leaves every user with an empty display list', () => {
  const fs = passwdFs({
    dirs: {
      '/run/user': { entries: ['1000'] },
      '/run/user/1000': { uid: 1000, entries: ['wayland-0'] },
    },
    sockets: { '/run/user/1000/wayland-0': 1000 },
  });
  const { users } = enumerate(fs);
  assert.equal(users.length, 1);
  assert.deepEqual(users[0].x11, []);
});