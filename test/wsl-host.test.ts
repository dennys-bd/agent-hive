import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WslDeps } from '../src/wsl/wsl-exe.js';
import { wslHost } from '../src/wsl/wsl-host.js';
import { FAKE_WSL, runBuffer } from './fake-distro.js';

const NO_WSL = { wsl: false, distros: [] };
const wslWith = (env: NodeJS.ProcessEnv, extra: Partial<WslDeps> = {}): WslDeps =>
  ({ command: [process.execPath, FAKE_WSL], run: runBuffer, env: { ...process.env, ...env }, ...extra });
const onWindows = (wsl: WslDeps) => wslHost({ platform: 'win32', wsl });

test('off win32 the host has no WSL fact and wsl.exe is never run (#1323)', async () => {
  let runs = 0;
  const run: WslDeps['run'] = async () => {
    runs += 1;
    return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  for (const platform of ['darwin', 'linux'] as const) assert.deepEqual(await wslHost({ platform, wsl: wslWith({}, { run }) }), { distros: [] });
  assert.equal(runs, 0);
});

test('a wsl.exe that is missing, fails or lists nothing is no WSL (#1323)', async () => {
  assert.deepEqual(await onWindows(wslWith({}, { command: ['/no/such/wsl.exe'] })), NO_WSL);
  assert.deepEqual(await onWindows(wslWith({})), NO_WSL); // the fake exits 1 with no FAKE_WSL_DISTROS
  assert.deepEqual(await onWindows(wslWith({ FAKE_WSL_DISTROS: '' })), NO_WSL);
});

test('one listed distro is WSL, and the marked one is the default (#1323)', async () => {
  assert.deepEqual(await onWindows(wslWith({ FAKE_WSL_DISTROS: 'Debian', FAKE_WSL_DEFAULT: 'Debian' })), { wsl: true, distros: ['Debian'], defaultDistro: 'Debian' });
});

test('a default that cannot be read leaves only defaultDistro out (#1323)', async () => {
  const run: WslDeps['run'] = async (file, args, opts) => {
    if (args.includes('-v')) throw new Error('no table');
    return runBuffer(file, args, opts);
  };
  assert.deepEqual(await onWindows(wslWith({ FAKE_WSL_DISTROS: 'Debian,Ubuntu' }, { run })), { wsl: true, distros: ['Debian', 'Ubuntu'] });
});

test('a marked distro that -l -q leaves out is no default (#1323)', async () => {
  const run: WslDeps['run'] = async (_file, args) =>
    ({ stdout: Buffer.from(args.includes('-v') ? '* Fedora    Installing      2\r\n' : 'Debian\r\n', 'utf16le'), stderr: Buffer.alloc(0) });
  assert.deepEqual(await onWindows(wslWith({}, { run })), { wsl: true, distros: ['Debian'] });
});
