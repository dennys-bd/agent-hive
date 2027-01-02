import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createThread, type HealthThread } from '../src/health/thread.js';
import { END_TIMEOUT_MS, type ProcessTable } from '../src/health/types.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';

const TABLE: ProcessTable = { at: 1, cores: 4, ram: 9, rows: [] };
const PTYS = [{ id: 'P1', root: 7 }];
const ASKED = { ptys: PTYS, ended: [{ id: 'E1' }] };

function rig(): { thread: HealthThread; workers: FakeHealthWorker[]; failures: string[]; readings: number[] } {
  const workers: FakeHealthWorker[] = [];
  const failures: string[] = [];
  const readings: number[] = [];
  const thread = createThread(() => {
    const fake = new FakeHealthWorker();
    workers.push(fake);
    return asWorker(fake);
  }, ({ rss }) => { readings.push(rss ?? 0); }, (why) => { failures.push(why); });
  return { thread, workers, failures, readings };
}

test('a table still out when the machine is asked again is no failure, and each answer reaches its own question (#978)', async () => {
  const { thread, workers, failures, readings } = rig();
  thread.ask();
  const table = thread.askTable(ASKED);
  workers[0].answer({ rss: 5 });
  thread.ask();
  workers[0].answerTable(TABLE);
  assert.deepEqual([await table, workers.length, failures, readings, workers[0].tables, workers[0].endedAsked], [TABLE, 1, [], [5], [PTYS], [[{ id: 'E1' }]]]);
});

test('a table answers nothing with no thread up, and never starts one (#978)', async () => {
  const { thread, workers } = rig();
  assert.equal(await thread.askTable(ASKED), undefined);
  assert.equal(workers.length, 0);
});

test('a thread that fails, is replaced or is dropped settles the table it owed (#978)', async () => {
  const failed = rig();
  failed.thread.ask();
  const first = failed.thread.askTable(ASKED);
  failed.workers[0].fail('boom');
  assert.equal(await first, undefined);
  failed.thread.ask();
  const second = failed.thread.askTable(ASKED);
  failed.thread.ask(); // the machine's answer never came
  assert.equal(await second, undefined);
  const third = failed.thread.askTable(ASKED);
  failed.workers[1].answerTable(TABLE); // a late one of the replaced thread
  await failed.thread.drop();
  assert.equal(await third, undefined);
});

const TARGET = { pid: 10, startKey: 's', ptyId: 'E1' };

test('an end has a slot of its own beside the table\'s, one at a time (#981)', async () => {
  const { thread, workers } = rig();
  assert.equal(await thread.end(TARGET, ASKED), 'failed', 'no thread is up, and none is started');
  thread.ask();
  const [table, end] = [thread.askTable(ASKED), thread.end(TARGET, ASKED)];
  assert.equal(await thread.end(TARGET, ASKED), 'failed', 'one is out');
  workers[0].answerEnd('gone');
  workers[0].answerTable(TABLE);
  assert.deepEqual([await end, await table, workers[0].ends], ['gone', TABLE, [TARGET]]);
});

test('an end still out when its thread fails or is dropped is failed, never gone (#981)', async () => {
  const { thread, workers } = rig();
  thread.ask();
  const failed = thread.end(TARGET, ASKED);
  workers[0].fail('boom');
  assert.equal(await failed, 'failed');
  thread.ask();
  const dropped = thread.end(TARGET, ASKED);
  await thread.drop();
  assert.equal(await dropped, 'failed');
});

test('an end with no answer in its time is failed, and its late answer is never the next one\'s (#981)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { thread, workers } = rig();
  thread.ask();
  const first = thread.end(TARGET, ASKED);
  t.mock.timers.tick(END_TIMEOUT_MS);
  assert.equal(await first, 'failed');
  assert.equal(await thread.end(TARGET, ASKED), 'failed', 'the thread still owes the first');
  workers[0].answerEnd('ended');
  const next = thread.end(TARGET, ASKED);
  workers[0].answerEnd('gone');
  assert.equal(await next, 'gone');
});
