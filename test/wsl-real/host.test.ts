// Whether the real wsl.exe says WSL is installed and marks the lane's distro as the default (#1323), which the fake of the other lanes
// cannot prove. The lane installs one distro, so it is the default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wslHost } from '../../src/wsl/wsl-host.js';
import { runBuffer } from '../fake-distro.js';
import { DISTRO } from './real-wsl.js';

test('the real wsl.exe answers wsl true, lists the lane\'s distro and names it as the default (#1323)', async () => {
  const host = await wslHost({ platform: process.platform, wsl: { command: ['wsl.exe'], run: runBuffer, env: process.env } });
  assert.equal(host.wsl, true);
  assert.ok(host.distros.includes(DISTRO), host.distros.join(','));
  assert.equal(host.defaultDistro, DISTRO);
});
