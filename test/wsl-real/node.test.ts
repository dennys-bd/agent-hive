// A distro with a Node 24 of its own (#1314): the Hive's, left there by the bare step, is not used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiveFolderOf, realWsl } from './real-wsl.js';

test('the distro\'s own Node 24 runs the helper though the Hive\'s is there (#1314)', async (t) => {
  const { machine } = realWsl(t);
  await machine.whenReady();
  assert.equal((await machine.fs.stat(`${await hiveFolderOf(machine)}/node`)).isFile(), true);
  assert.equal(machine.hiveNode(), undefined);
});
