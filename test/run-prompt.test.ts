import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTINUE_PROMPT, runPrompt, UNBLOCKED_PROMPT } from '../src/run-prompt.js';
import { stackedPrLine } from '../src/spawn.js';
import type { Activity, Effect, SpawnRun, Stage, Task } from '../src/types.js';

const STAGE: Stage = { name: 'Spec', from: {}, prompt: '/spec {url}' };
const TASK: Task = { item: { itemId: 'board:1', id: '1', title: 'T', body: '', url: 'https://github.com/o/r/issues/1' }, stage: 'Spec', boardColumn: '', auto: true };
const told = (run: SpawnRun, work: Partial<Activity> = {}): string => {
  const activity: Activity = { id: 'a1', kind: 'task', workspace: 'hive', ...work };
  const effect: Extract<Effect, { type: 'spawn' }> = { type: 'spawn', worker: { id: 'w1', status: 'working' }, activity, task: TASK, stage: STAGE, session: run === 'stage' ? 'new' : 'continue', run };
  return runPrompt(effect);
};

test('each run is told its own prompt: the stage\'s, Continue\'s line, or that nothing blocks the stage any more (#283, #1196)', () => {
  assert.deepEqual([told('stage'), told('continue'), told('unblocked')], ['/spec https://github.com/o/r/issues/1', CONTINUE_PROMPT, UNBLOCKED_PROMPT]);
});

test('a run after a block is told the stacked-PR line, since its start may have chosen a base (#131, #1196)', () => {
  const base = { ref: 'feat/base', tellWorker: true };
  assert.equal(told('unblocked', { base }), UNBLOCKED_PROMPT + stackedPrLine(base.ref));
});
