import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRetrying, SOURCE_ACTION_DELAYS_MS, sourceActionContext, sourceActionMessage, type SourceActionTarget } from '../src/source-action-retry.js';

const GITHUB_GENERIC = 'Something went wrong while executing your query on 2026-11-25T14:02:11Z. Please include `C3F2:1A2B:3C4D` when reporting this issue.';
const TARGET: SourceActionTarget = { action: 'archive', task: '12', taskId: 'board:I12' };

function harness(failures: number, message = GITHUB_GENERIC) {
  const waits: number[] = [];
  const lines: string[] = [];
  let made = 0;
  const apply = async (): Promise<void> => {
    made += 1;
    if (made <= failures) throw new Error(message);
  };
  const deps = { sleep: async (ms: number) => { waits.push(ms); }, warn: (line: string) => { lines.push(line); } };
  return { apply, deps, waits, lines, made: () => made };
}

test('a source action\'s log context names the action and the task; its task error carries the prefix, the action and the source\'s words (#1075)', () => {
  assert.equal(sourceActionContext(TARGET), 'source.apply(archive) task=12 task_id=board:I12');
  assert.equal(sourceActionMessage('close', 'drafts cannot be closed'), 'source action failed: close · drafts cannot be closed');
});

test('applyRetrying makes a transiently failed action again after 2 s, then 5 s, one warn line per retry (#1075 decisions 2, 9)', async () => {
  const h = harness(2);
  await applyRetrying(h.apply, TARGET, h.deps);
  assert.deepEqual([h.made(), h.waits], [3, [2000, 5000]]);
  assert.deepEqual(h.lines, [
    `source.apply(archive) task=12 task_id=board:I12: attempt 1 failed, retrying in 2s: ${GITHUB_GENERIC}`,
    `source.apply(archive) task=12 task_id=board:I12: attempt 2 failed, retrying in 5s: ${GITHUB_GENERIC}`,
  ]);
});

test('applyRetrying gives up after four attempts with the last error; a refusal fails at once (#1075 decisions 2, 4)', async () => {
  const down = harness(Number.POSITIVE_INFINITY);
  await assert.rejects(applyRetrying(down.apply, TARGET, down.deps), { message: GITHUB_GENERIC });
  assert.deepEqual([down.made(), down.waits, down.lines.length], [4, [...SOURCE_ACTION_DELAYS_MS], 3]);
  const refused = harness(1, 'must have admin rights');
  await assert.rejects(applyRetrying(refused.apply, TARGET, refused.deps), { message: 'must have admin rights' });
  assert.deepEqual([refused.made(), refused.waits, refused.lines], [1, [], []]);
});
