import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { MachinesAnswer } from '../src/types.js';
import { bootLateGit, lateGit, SHELL_FILES } from './fixtures/late-git.js';

const present = (home: string): string[] => SHELL_FILES.filter((file) => existsSync(join(home, file)));
const errorsOf = async (home: string): Promise<string[]> => (await readFile(join(home, 'hive.log'), 'utf8')).split('\n').filter((line) => / ERROR /.test(line));

test('a check again that finds Git clears the lack and writes the files that waited for a shell, with no settings save (#1337)', async (t) => {
  const git = lateGit();
  const { home, call } = await bootLateGit(t, git);
  const before = (await (await call('POST', '/tools/check')).json()) as MachinesAnswer;
  assert.deepEqual([before.machines[0]?.lacks.some((lack) => lack.what === 'git'), present(home)], [true, []]);
  git.install();
  const after = (await (await call('POST', '/tools/check')).json()) as MachinesAnswer;
  assert.equal(after.machines[0]?.lacks.some((lack) => lack.what === 'git'), false);
  assert.deepEqual([present(home), await errorsOf(home)], [SHELL_FILES, []]);
});

test('the write waits for a settings save that runs at the same time (#1337)', async (t) => {
  const git = lateGit();
  const { home, call } = await bootLateGit(t, git);
  git.install();
  const [saved, checked] = await Promise.all([call('POST', '/settings', { prefix: 'HIVE' }), call('POST', '/tools/check')]);
  assert.deepEqual([saved.status, checked.status], [200, 200]);
  assert.deepEqual([present(home), await errorsOf(home)], [SHELL_FILES, []]);
});

test('a home written with a shell is not written again by a check (#1337)', async (t) => {
  const git = lateGit();
  git.install();
  const { home, call } = await bootLateGit(t, git);
  assert.deepEqual(present(home), SHELL_FILES);
  await rm(join(home, 'bin'), { recursive: true });
  assert.equal((await call('POST', '/tools/check')).status, 200);
  assert.equal(existsSync(join(home, 'bin')), false);
});
