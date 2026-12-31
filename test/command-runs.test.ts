import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommandRunStore } from '../src/command-runs.js';

const START = Date.parse('2026-12-30T10:00:00.000Z');
const at = (second: number): string => new Date(START + second * 1000).toISOString();

// A store whose clock moves one second at each start and each end: the first change is at second 0
function store() {
  let second = 0;
  return createCommandRunStore(() => new Date(START + second++ * 1000));
}
const run = (ptyId: string, name = 'test', activityId = 'a1') => ({ activityId, name, ptyId, channelId: `command:hive:${name}` });

test('a run is listed as running with its name, pty and channel and no end; exit 0 is done and exit 1 is failed, both with start and end (#971)', () => {
  const runs = store();
  assert.deepEqual(runs.list(), [], 'a new store lists nothing');
  runs.begin(run('P1'));
  runs.begin(run('P2', 'lint'));
  assert.deepEqual(runs.list(), [{ ...run('P1'), state: 'running', startedAt: at(0) }, { ...run('P2', 'lint'), state: 'running', startedAt: at(1) }]);
  runs.end('P1', 0, false);
  runs.end('P2', 1, false);
  assert.deepEqual(runs.list(), [
    { ...run('P1'), state: 'done', startedAt: at(0), endedAt: at(2), exitCode: 0 },
    { ...run('P2', 'lint'), state: 'failed', startedAt: at(1), endedAt: at(3), exitCode: 1 },
  ]);
});

test('a second run of a name keeps the first\'s result until it ends, then replaces it (#971)', () => {
  const runs = store();
  runs.begin(run('P1'));
  runs.end('P1', 1, false);
  runs.begin(run('P2'));
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P1', 'failed'], ['P2', 'running']]);
  runs.end('P2', 0, false);
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P2', 'done']]);
});

test('an end replaces no live run of its name, no other name and no other activity (#971)', () => {
  const runs = store();
  for (const each of [run('P1'), run('P2'), run('P3', 'lint'), run('P4', 'test', 'a2')]) runs.begin(each);
  for (const id of ['P3', 'P4', 'P1']) runs.end(id, 0, false);
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P1', 'done'], ['P2', 'running'], ['P3', 'done'], ['P4', 'done']]);
});

test('a stopped run is done with stopped; an unknown id and a second end change nothing (#971)', () => {
  const runs = store();
  runs.begin(run('P1'));
  runs.end('nope', 1, false);
  assert.equal(runs.list()[0]?.state, 'running');
  runs.end('P1', 0, true);
  const ended = [{ ...run('P1'), state: 'done', startedAt: at(0), endedAt: at(1), exitCode: 0, stopped: true }];
  assert.deepEqual(runs.list(), ended);
  runs.end('P1', 1, false);
  assert.deepEqual(runs.list(), ended);
});
