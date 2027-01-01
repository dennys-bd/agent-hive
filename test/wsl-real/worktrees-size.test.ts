// The size of a distro's worktrees folder (#982) with the distro's own du, over the link its machine already has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createWorktreesSize } from '../../src/health/worktrees-size.js';
import { fakeLog } from '../fakes.js';
import { DISTRO, realWsl, within } from './real-wsl.js';

const MEASURE_MS = 30_000;
const FILE = 256 * 1024;

test('a connected distro\'s worktrees folder is measured by its own du (#982)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const path = await freshDir();
  const folder = machine.paths.join(path, '.hive', 'worktrees', 'hive-982-x');
  await machine.fs.mkdir(folder, { recursive: true });
  await machine.fs.writeFile(machine.paths.join(folder, 'file'), randomBytes(FILE));
  const { log, lines } = fakeLog();
  const sizes = createWorktreesSize({
    workspaces: () => [{ name: 'site', path, machine: `wsl:${DISTRO}` }], machineFor: () => machine, log, now: Date.now,
    startWorker: () => assert.fail('no folder here is the host\'s'),
  });
  t.after(() => sizes.stop());
  await within(MEASURE_MS, async () => sizes.read().measuredAt !== undefined, 'the end of the measure');
  const { size, unread, notRunning } = sizes.read();
  assert.deepEqual([unread, notRunning, lines], [[], [], []]);
  assert.ok((size ?? 0) >= FILE, String(size));
});
