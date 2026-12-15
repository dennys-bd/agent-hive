import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transcriptDir } from '../src/agents/claude-transcript.js';
import type { Machine } from '../src/machine.js';
import { launchable } from '../src/server-unblocked.js';
import type { AgentId, Effect, SpawnRun } from '../src/types.js';
import { machineWith } from './fake-machine.js';
import { type AfterHost, tempDir } from './temp-dir.js';

type Spawn = Extract<Effect, { type: 'spawn' }>;
const SESSION = 'a1b2c3d4-0000-4000-8000-000000001196';
const spawnOf = (run: SpawnRun = 'unblocked', agent: AgentId = 'claude'): Spawn => ({
  type: 'spawn', worker: { id: 'w1', status: 'working', agent }, activity: { id: 'a1', kind: 'task', workspace: 'hive', sessionId: SESSION },
  task: { item: { itemId: 'board:1', id: '1', title: 'T', body: '', url: '' }, stage: 'Spec', boardColumn: '', auto: true },
  stage: { name: 'Spec', from: {}, prompt: '/spec' }, session: 'continue', run,
});
// A Claude config dir and a worktree of the test's own, and the lines the check logs
async function place(t: AfterHost): Promise<{ machine: Machine; cwd: string; lines: string[]; log: { info(line: string): void } }> {
  const lines: string[] = [];
  return { machine: machineWith({ claudeConfigDir: await tempDir(t, 'claude-') }), cwd: await tempDir(t, 'wt-'), lines, log: { info: (line) => void lines.push(line) } };
}

test('a blocked session whose transcript is there is resumed as the reducer asked (#1196)', async (t) => {
  const { machine, cwd, lines, log } = await place(t);
  const dir = transcriptDir(machine, cwd);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${SESSION}.jsonl`), '{}\n');
  const effect = spawnOf();
  assert.equal(await launchable(effect, machine, cwd, log), effect);
  assert.deepEqual(lines, []);
});

test('one whose transcript is gone becomes a new session under the same id, told the stage\'s prompt, and the log says so (#1196)', async (t) => {
  const { machine, cwd, lines, log } = await place(t);
  const effect = spawnOf();
  assert.deepEqual(await launchable(effect, machine, cwd, log), { ...effect, run: 'stage', session: 'new' });
  assert.deepEqual(lines, ['blocked session a1b2c3d4 of #1 has no transcript: a new session runs the stage']);
});

test('any other run, Codex, and a check that throws are left as they are (#1196)', async (t) => {
  const { machine, cwd, log } = await place(t);
  for (const effect of [spawnOf('continue'), spawnOf('stage'), spawnOf('unblocked', 'codex')]) assert.equal(await launchable(effect, machine, cwd, log), effect);
  const broken = new Proxy(machine, { get: (target, key) => { if (key === 'fs') throw new Error('no disk'); return Reflect.get(target, key); } });
  const effect = spawnOf();
  assert.equal(await launchable(effect, broken, cwd, log), effect);
});
