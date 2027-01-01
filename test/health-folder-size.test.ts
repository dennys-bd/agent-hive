import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmod, link, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { folderSize, readFolder } from '../src/health/folder-size.js';
import { NO_POSIX_FAULTS } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const KB = 1024;
const FILE = 64 * KB; // over a cluster: NTFS keeps a tiny file inside its table, where it takes no block of its own
const BIG = 1024 * KB;
const NO_UNREADABLE = NO_POSIX_FAULTS || (process.getuid?.() === 0 && 'root reads a folder of mode 0');

test('a folder takes what its files take on the disk, nested ones too (#982)', async (t) => {
  const dir = await tempDir(t, 'size-');
  await mkdir(join(dir, 'a', 'b'), { recursive: true });
  await writeFile(join(dir, 'one'), randomBytes(FILE));
  await writeFile(join(dir, 'a', 'b', 'two'), randomBytes(FILE));
  const size = folderSize(dir);
  assert.ok(size >= 2 * FILE, `${size}: the blocks are read on this system`);
  assert.ok(size < 2 * FILE + BIG, `${size}: and nothing else is added`);
});

test('a folder that is not there takes nothing: its workspace has no worktree yet (#982)', async (t) => {
  assert.equal(folderSize(join(await tempDir(t, 'size-'), 'none')), 0);
});

test('a path that is no folder throws, and reads as its code, with no path in it (#982)', async (t) => {
  const file = join(await tempDir(t, 'size-'), 'file');
  await writeFile(file, 'x');
  assert.throws(() => folderSize(file));
  assert.deepEqual(readFolder(file), { code: 'ENOTDIR' });
});

test('a file with two hard links in the folder counts once (#982)', async (t) => {
  const dir = await tempDir(t, 'size-');
  await writeFile(join(dir, 'one'), randomBytes(BIG));
  await link(join(dir, 'one'), join(dir, 'two'));
  const size = folderSize(dir);
  assert.ok(size >= BIG && size < 2 * BIG, String(size));
});

test('a link to a folder outside is not followed (#982)', async (t) => {
  const outside = await tempDir(t, 'size-out-');
  await writeFile(join(outside, 'big'), randomBytes(BIG));
  const dir = await tempDir(t, 'size-');
  await symlink(outside, join(dir, 'link'), 'junction'); // the type counts on Windows only, where a junction needs no privilege
  assert.ok(folderSize(dir) < BIG);
});

// chmod is how the read is made to fail: the skip of what fails is the same code on every system
test('a subfolder that cannot be read is skipped and the rest counts (#982)', { skip: NO_UNREADABLE }, async (t) => {
  const dir = await tempDir(t, 'size-');
  const shut = join(dir, 'shut');
  await mkdir(shut);
  await writeFile(join(shut, 'big'), randomBytes(BIG));
  await writeFile(join(dir, 'one'), randomBytes(FILE));
  await chmod(shut, 0);
  t.after(() => chmod(shut, 0o700)); // or its removal fails
  const size = folderSize(dir);
  assert.ok(size >= FILE && size < BIG, String(size));
});

test('the real thread answers its folder\'s size, or a code without the path, and ends (#982)', async (t) => {
  const dir = await tempDir(t, 'size-');
  const file = join(dir, 'one');
  await writeFile(file, randomBytes(FILE));
  const ask = async (folder: string): Promise<unknown> => {
    const worker = new Worker(new URL('../src/health/worktrees-worker.js', import.meta.url), { workerData: { folder } });
    const ended = once(worker, 'exit');
    const [reading] = (await once(worker, 'message')) as [unknown];
    assert.deepEqual(await ended, [0]);
    return reading;
  };
  assert.deepEqual(await ask(dir), { size: folderSize(dir) });
  assert.deepEqual(await ask(file), { code: 'ENOTDIR' });
});
