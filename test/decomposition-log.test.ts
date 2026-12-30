import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteWrite } from '../src/decomposition-log.js';
import { fakeLog } from './fakes.js';

const step = (id: string, value: number | string) => ({ type: 'decompositionIssue' as const, taskId: 'board:I7', id, value });
function noted(recorded: Record<string, number> = {}) {
  const { log, lines } = fakeLog();
  const times = [1000, 2240];
  return { lines, write: noteWrite(log, async () => [], { id: '7', target: 'github', recorded }, () => times.shift() ?? 2240) };
}

test('a write that ends logs what this press created, its PR and how long it took (#1352)', async () => {
  const { lines, write } = noted({ design: 7, '1': 101 });
  for (const event of [step('1.1', 102), step('2', 103), step('pr', 300), step('done', 7)]) await write.dispatch(event);
  write.ended(200);
  assert.deepEqual(lines, ['INFO decomposition #7: write to github started, steps recorded: 2', 'INFO decomposition #7: write ended in 1.2 s, created 2: 102, 103, PR #300']);
});

test('a merge refused after the write is no stopped write; one that created nothing says 0 (#1352)', async () => {
  const { lines, write } = noted({ design: 7, '1': 101 });
  await write.dispatch(step('done', 7));
  write.ended(409, 'merge');
  assert.equal(lines[1], 'INFO decomposition #7: write ended in 1.2 s, created 0');
});

test('a list over 50 numbers is cut with how many were left out (#1352)', async () => {
  const { lines, write } = noted();
  for (let n = 1; n <= 53; n += 1) await write.dispatch(step(String(n), 100 + n));
  await write.dispatch(step('done', 7));
  write.ended(200);
  assert.ok(lines[1]?.includes('created 53: 101, ') && lines[1].endsWith(', 150 and 3 more'), lines[1]);
});

test('a write that stops warns with its status, its code and the steps recorded so far (#1352)', async () => {
  const { lines, write } = noted({ design: 7 });
  await write.dispatch(step('1', 101));
  write.ended(502, 'transient');
  assert.equal(lines[1], 'WARN decomposition #7: write stopped with 502 (transient), steps recorded: 2');
  const plain = noted();
  plain.write.ended(400);
  assert.equal(plain.lines[1], 'WARN decomposition #7: write stopped with 400, steps recorded: 0');
});
