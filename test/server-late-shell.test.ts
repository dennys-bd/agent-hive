import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MachinesAnswer } from '../src/types.js';
import { fakeSourceFactory, GITHUB_ENTRY, STAGES } from './fakes.js';
import { bootLateGit, lateGit, SHELL_FILES } from './fixtures/late-git.js';

const HELD_MS = 300; // long enough for a write that did not wait to have answered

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
  let started = (): void => undefined;
  let refuse = (): void => undefined;
  const isSaving = new Promise<void>((resolve) => { started = resolve; });
  // The save is held on its source and then refused, so it writes no file of its own: what is there at the end came from the check
  const held = new Promise<void>((_resolve, reject) => { refuse = () => reject(new Error('no such source')); });
  const { home, call } = await bootLateGit(t, git, {
    sourceFactory: (spec) => ({ ...fakeSourceFactory().factory(spec), resolveFields: () => { started(); return held; } }),
  });
  git.install();
  const saved = call('POST', '/settings', { prefix: 'HIVE', sources: [GITHUB_ENTRY], flows: [{ name: 'main', stages: STAGES }] });
  await Promise.race([isSaving, saved.then(async (res) => assert.fail(`the save ended first: ${await res.text()}`))]);
  const checked = call('POST', '/tools/check');
  assert.equal(await Promise.race([checked.then(() => 'answered'), sleep(HELD_MS, 'waiting')]), 'waiting');
  assert.deepEqual(present(home), []);
  refuse();
  assert.deepEqual([(await saved).status, (await checked).status], [400, 200]);
  assert.deepEqual([present(home), await errorsOf(home)], [SHELL_FILES, []]);
});

test('a write that fails is logged and the next check tries again (#1337)', async (t) => {
  for (const folder of ['bin', 'command-shims']) {
    const git = lateGit();
    const { home, call } = await bootLateGit(t, git);
    await writeFile(join(home, folder), 'a file where the folder goes');
    git.install();
    assert.equal((await call('POST', '/tools/check')).status, 200);
    assert.deepEqual([(await errorsOf(home)).length, present(home).length < SHELL_FILES.length], [1, true], folder);
    await rm(join(home, folder));
    assert.equal((await call('POST', '/tools/check')).status, 200);
    assert.deepEqual([present(home), (await errorsOf(home)).length], [SHELL_FILES, 1], folder);
  }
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
