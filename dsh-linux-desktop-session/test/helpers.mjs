/**
 * Shared fixtures for this bundle's `node --test` suite (run with
 * `npm test` / `node --test test/`).
 *
 * The suite is dependency-free by design: node's built-in test runner only.
 * Two fixture styles appear across the files:
 *
 *   - `makeFakeFs` drives the injectable-fs modules (discover.js,
 *     enumerate.js) with a synthetic tree — no real filesystem access;
 *   - the runner (runner.js) re-validates against the REAL filesystem, so
 *     runner.test.mjs builds real fixtures: a temporary runtime dir with
 *     real unix sockets (node:net listen), real cookie files, and a fake
 *     chained runner outside the workspace that dumps the environment the
 *     confined command would have seen.
 *
 * Temporary roots come from `makeTmpRoot` (os.tmpdir() + mkdtemp) and are
 * removed in each file's after hook; nothing under /tmp is shared between
 * test files.
 */
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { runRunner } from '../runner.js';

/** The uid the test process runs as; fixture trees key their session on it. */
export const UID = typeof process.getuid === 'function' ? process.getuid() : 1000;

/**
 * A minimal provider profile in the bwrap dialect (runner.js's argv
 * contract): root ro-bind, /dev, /proc, tmpfs /tmp, unshared pid namespace,
 * die-with-parent, then the command.
 */
export const PROFILE = [
  '--ro-bind', '/', '/',
  '--dev', '/dev',
  '--proc', '/proc',
  '--tmpfs', '/tmp',
  '--unshare-pid',
  '--die-with-parent',
  '--', 'true',
];

/**
 * Build an xauth cookie buffer in the on-disk format discover.js's
 * parseXauthFile expects: per entry — family u16be, address length u16be,
 * address bytes, display number u16be, one display-number byte, data-type
 * name length u16be, name, data length u16be, data. One entry per display
 * number given.
 * @param {...number} displayNumbers
 * @returns {Buffer}
 */
export function cookieBuffer(...displayNumbers) {
  const entries = displayNumbers.map((display) => {
    const entry = Buffer.alloc(2 + 2 + 2 + 1 + 2 + 4 + 2 + 4);
    let off = 0;
    entry.writeUInt16BE(0, off); off += 2;          // address family (unused)
    entry.writeUInt16BE(0, off); off += 2;          // address length 0
    entry.writeUInt16BE(display, off); off += 2;    // display number
    entry.writeUInt8(0, off); off += 1;             // display-number byte (skipped)
    entry.writeUInt16BE(4, off); off += 2;          // name length
    entry.write('MIT-', off); off += 4;             // name
    entry.writeUInt16BE(4, off); off += 2;          // data length
    entry.write('dead', off);                       // data
    return entry;
  });
  return Buffer.concat(entries);
}

/**
 * A synthetic filesystem for the injectable-fs modules, declared as plain
 * data:
 *   - `dirs`:    path -> { uid?, entries?: string[], readable?: boolean }
 *   - `sockets`: path -> owning uid (statSync reports it, lstatSync the socket)
 *   - `files`:   path -> { bytes?: Buffer | string, mtimeMs?: number }
 * Unknown paths throw ENOENT-shaped errors, exactly as the real fs does, so
 * the modules' try/catch fallbacks behave as they would on a real machine.
 * @param {{ dirs?: object, sockets?: object, files?: object }} [spec]
 * @returns {object} an fs replacement (statSync/lstatSync/accessSync/readdirSync/readFileSync)
 */
export function makeFakeFs(spec = {}) {
  const dirs = spec.dirs ?? {};
  const sockets = spec.sockets ?? {};
  const files = spec.files ?? {};
  const enoent = (path) => Object.assign(new Error(`ENOENT: no such file or directory, fake '${path}'`), { code: 'ENOENT' });
  return {
    statSync(path) {
      if (path in dirs) {
        return { isDirectory: () => true, isFile: () => false, uid: dirs[path].uid ?? 0 };
      }
      if (path in sockets) {
        return { isDirectory: () => false, isFile: () => false, uid: sockets[path] };
      }
      if (path in files) {
        return { isDirectory: () => false, isFile: () => true, mtimeMs: files[path].mtimeMs ?? 0 };
      }
      throw enoent(path);
    },
    lstatSync(path) {
      if (path in sockets) return { isSocket: () => true };
      throw enoent(path);
    },
    accessSync(path) {
      if (path in dirs && dirs[path].readable !== false) return;
      throw Object.assign(new Error(`EACCES: permission denied, fake '${path}'`), { code: 'EACCES' });
    },
    readdirSync(path) {
      if (path in dirs) return [...(dirs[path].entries ?? [])];
      throw enoent(path);
    },
    readFileSync(path, encoding) {
      if (path in files) {
        const bytes = Buffer.isBuffer(files[path].bytes) ? files[path].bytes : Buffer.from(files[path].bytes ?? '');
        return encoding === undefined ? Buffer.from(bytes) : bytes.toString(encoding);
      }
      throw enoent(path);
    },
  };
}

/**
 * A fresh temporary root for one test file (unique per mkdtemp call, so
 * parallel test files never collide). Remove it in the file's after hook.
 * @param {string} prefix
 * @returns {string}
 */
export function makeTmpRoot(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * Listen a real unix socket at `path` (the liveness check runner.js and
 * discover.js perform). Resolves once the socket is bound; the caller closes
 * the returned server to release the path.
 * @param {string} path
 * @returns {Promise<import('node:net').Server>}
 */
export async function listenUnix(path) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  return server;
}

/**
 * The fake chained runner runRunner hands off to when
 * DSH_LINUX_DESKTOP_CHAIN_RUNNER points at it: a tiny CJS script that dumps
 * the session variables the confined command would have seen (plus the argv
 * tail — the extended bwrap profile) to the JSON file named by
 * TEST_CHAIN_DUMP. It sits outside the workspace, which is what the runner's
 * trust rule requires, and it never confines anything.
 * @param {string} tmpRoot
 * @returns {string} the absolute script path
 */
export function writeChainRunner(tmpRoot) {
  const script = `const fs = require('node:fs');
const KEYS = ['WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'XAUTHORITY', 'PULSE_SERVER'];
const env = {};
for (const key of KEYS) env[key] = process.env[key] ?? null;
fs.writeFileSync(process.env.TEST_CHAIN_DUMP, JSON.stringify({ env, argv: process.argv.slice(2) }));
`;
  const path = join(tmpRoot, 'fake-chain.cjs');
  writeFileSync(path, script);
  return path;
}

/**
 * Drive runRunner() with the fake chained runner as the observation point
 * and return what the confined command would have received. Every call gets
 * a minimal base environment (PATH/HOME, the chain knob, the dump path); the
 * caller's `env` merges on top and may override the knob (e.g. to point at
 * an invalid path for the trust-rule tests).
 * @param {string} tmpRoot root holding the fake chain runner
 * @returns {{ chainRunner: string, run: (env?: Record<string, string | undefined>, cwd?: string) => Promise<{ code: number, env: Record<string, string | null>, argv: string[] }> }}
 */
export function makeRunnerHarness(tmpRoot) {
  const chainRunner = writeChainRunner(tmpRoot);
  let dumps = 0;
  return {
    chainRunner,
    async run(env = {}, cwd = process.cwd()) {
      const dumpPath = join(tmpRoot, `dump-${dumps}.json`);
      dumps += 1;
      const code = await runRunner(PROFILE, {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TEST_CHAIN_DUMP: dumpPath,
        DSH_LINUX_DESKTOP_CHAIN_RUNNER: chainRunner,
        ...env,
      }, cwd);
      const dump = JSON.parse(readFileSync(dumpPath, 'utf8'));
      return { code, env: dump.env, argv: dump.argv };
    },
  };
}

/**
 * Capture everything written to process.stderr during `fn` (the runner's
 * non-fatal notes go there in-process). Returns the captured text and the
 * function's result.
 * @param {() => Promise<void> | void} fn
 * @returns {Promise<{ result: unknown, text: string }>}
 */
export async function captureStderr(fn) {
  const original = process.stderr.write;
  let text = '';
  process.stderr.write = (chunk) => {
    text += String(chunk);
    return true;
  };
  try {
    const result = await fn();
    return { result, text };
  } finally {
    process.stderr.write = original;
  }
}