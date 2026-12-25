// The installer reads WSL's distros from the registry (#1351, build/installer-detect.nsh), the Hive from wsl.exe (#1323). Both must see the
// same ones, which only a real WSL can show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { wslHost } from '../../src/wsl/wsl-host.js';
import { runBuffer } from '../fake-distro.js';

const LXSS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss';
const regValue = (key: string, name: string): string | undefined => new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.+?)\\s*$`, 'm').exec(key)?.[1];

test('the registry\'s installed distros are the ones the Hive lists (#1351)', async () => {
  const { stdout } = await promisify(execFile)('reg.exe', ['query', LXSS, '/s']);
  const installed = stdout.split(/^(?=HKEY_)/m).filter((key) => regValue(key, 'State') === '0x1').map((key) => regValue(key, 'DistributionName'));
  const { distros } = await wslHost({ platform: process.platform, wsl: { command: ['wsl.exe'], run: runBuffer, env: process.env } });
  assert.ok(distros.length > 0);
  assert.deepEqual(installed.sort(), [...distros].sort());
});
