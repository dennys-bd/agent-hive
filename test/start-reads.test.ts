import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SourceRateLimitError } from '../src/source-errors.js';
import { createStartReads, START_READS_PER_MINUTE } from '../src/start-reads.js';
import type { Item, SourceItemRead, State, Task } from '../src/types.js';
import { fakeLog } from './fakes.js';

// #1256: the server's live read of a task before its stage run starts: budgeted for the fill, one at a time per task.

const item = (n: number): Item => ({ itemId: `sprint:I${n}`, id: `CU-${n}`, title: `T${n}`, body: '', url: `https://app.clickup.com/t/${n}`, source: 'sprint' });
const task = (n: number): Task => ({ item: item(n), stage: 'dev', boardColumn: 'To Do', auto: true });
const NO_SYNCS: State['syncs'] = {};
const AT = Date.parse('2026-12-20T12:00:00.000Z');

function fakeSource(answers: (SourceItemRead | Error)[]): { item: (itemId: string, url: string) => Promise<SourceItemRead>; calls: string[] } {
  const calls: string[] = [];
  let next = 0;
  return {
    calls,
    item: async (itemId, url) => {
      calls.push(`${itemId} ${url}`);
      const answer = answers[Math.min(next, answers.length - 1)];
      next += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}
const reads = (now = () => AT) => {
  const { log, lines } = fakeLog();
  const retries: string[] = [];
  return { lines, retries, reads: createStartReads({ log, reportRetry: async (source, until) => { retries.push(`${source} ${until}`); }, now }) };
};

test('a listing read answers its entry; filter, project, gone and a rejection answer no entry, the rejection logged with the id (#1256)', async () => {
  const entry = { item: item(1), column: 'To Do' };
  const source = fakeSource([{ reason: 'listing', entry }, { reason: 'filter', entry }, { reason: 'project', item: item(1) }, { reason: 'gone' }, new Error('boom')]);
  const { reads: r, lines } = reads();
  assert.deepEqual(await r.forStart('sprint', source, task(1)), { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1', entry });
  for (let i = 0; i < 4; i++) assert.deepEqual(await r.forStart('sprint', source, task(1)), { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1' });
  assert.deepEqual(source.calls[0], 'sprint:I1 https://app.clickup.com/t/1');
  assert.ok(lines.includes('ERROR start read #sprint:I1: boom'), lines.join('\n'));
});

test('a rate limited read puts the source in backoff and answers no entry (#1256)', async () => {
  const { reads: r, retries } = reads();
  assert.deepEqual(await r.forStart('sprint', fakeSource([new SourceRateLimitError('2026-12-20T12:01:00.000Z')]), task(1)), { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1' });
  assert.deepEqual(retries, ['sprint 2026-12-20T12:01:00.000Z']);
});

test('the fill reads at most START_READS_PER_MINUTE a minute per source; past it, no call and no entry, until the minute passes (#1256)', async () => {
  let clock = AT;
  const source = fakeSource([{ reason: 'gone' }]);
  const { reads: r } = reads(() => clock);
  for (let n = 0; n < START_READS_PER_MINUTE; n++) await r.forFill('sprint', source, task(n), NO_SYNCS);
  assert.deepEqual(await r.forFill('sprint', source, task(99), NO_SYNCS), { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I99' });
  assert.equal(source.calls.length, START_READS_PER_MINUTE);
  await r.forFill('other', source, task(98), NO_SYNCS);
  assert.equal(source.calls.length, START_READS_PER_MINUTE + 1, 'each source has its own budget');
  clock = AT + 60_000;
  await r.forFill('sprint', source, task(97), NO_SYNCS);
  assert.equal(source.calls.length, START_READS_PER_MINUTE + 2);
});

test('the fill makes no call while its source is in backoff: rate limited or under its quota reserve (#1256)', async () => {
  const source = fakeSource([{ reason: 'gone' }]);
  const { reads: r } = reads();
  const waiting: State['syncs'] = { sprint: { backoffUntil: '2026-12-20T12:05:00.000Z' } };
  const reserve: State['syncs'] = { sprint: { quota: { limit: 100, remaining: 0, resetsAt: '2026-12-20T12:05:00.000Z', at: '2026-12-20T11:59:00.000Z' } } };
  assert.deepEqual(await r.forFill('sprint', source, task(1), waiting), { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1' });
  assert.deepEqual(await r.forFill('sprint', source, task(1), reserve), { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1' });
  assert.deepEqual(source.calls, []);
});

test('two requests for one task while its read runs make one call: the fill\'s second answers nothing, a manual start shares the answer (#1256)', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  const source = { item: async (itemId: string): Promise<SourceItemRead> => { calls.push(itemId); await gate; return { reason: 'gone' }; } };
  const { reads: r } = reads();
  const first = r.forFill('sprint', source, task(1), NO_SYNCS);
  assert.equal(await r.forFill('sprint', source, task(1), NO_SYNCS), undefined);
  const manual = r.forStart('sprint', source, task(1));
  release();
  assert.deepEqual([await first, await manual], [{ type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1' }, { type: 'blockersRead', source: 'sprint', itemId: 'sprint:I1' }]);
  assert.deepEqual(calls, ['sprint:I1']);
  await r.forStart('sprint', source, task(1));
  assert.deepEqual(calls, ['sprint:I1', 'sprint:I1'], 'once the read ended, the next one calls again');
});
