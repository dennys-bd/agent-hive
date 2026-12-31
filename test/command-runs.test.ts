import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommandRunStore, FINISHED_LINES_MAX, RECENT_LINES_MAX } from '../src/command-runs.js';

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
  runs.begin(run('P1'), 'hive');
  runs.begin(run('P2', 'lint'), 'hive');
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
  runs.begin(run('P1'), 'hive');
  runs.end('P1', 1, false);
  runs.begin(run('P2'), 'hive');
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P1', 'failed'], ['P2', 'running']]);
  runs.end('P2', 0, false);
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P2', 'done']]);
});

test('an end replaces no live run of its name, no other name and no other activity (#971)', () => {
  const runs = store();
  for (const each of [run('P1'), run('P2'), run('P3', 'lint'), run('P4', 'test', 'a2')]) runs.begin(each, 'hive');
  for (const id of ['P3', 'P4', 'P1']) runs.end(id, 0, false);
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P1', 'done'], ['P2', 'running'], ['P3', 'done'], ['P4', 'done']]);
});

test('a stopped run is done with stopped; an unknown id and a second end change nothing (#971)', () => {
  const runs = store();
  runs.begin(run('P1'), 'hive');
  runs.end('nope', 1, false);
  assert.equal(runs.list()[0]?.state, 'running');
  runs.end('P1', 0, true);
  const ended = [{ ...run('P1'), state: 'done', startedAt: at(0), endedAt: at(1), exitCode: 0, stopped: true }];
  assert.deepEqual(runs.list(), ended);
  runs.end('P1', 1, false);
  assert.deepEqual(runs.list(), ended);
});

const typed = (ptyId: string, line: string, activityId = 'a1') => ({ activityId, line, ptyId, channelId: 'line:hive' });
type Store = ReturnType<typeof store>;
const ran = (runs: Store, ptyId: string, line: string, { activityId = 'a1', workspace = 'hive' } = {}): void => {
  runs.begin(typed(ptyId, line, activityId), workspace);
  runs.end(ptyId, 0, false);
};

test('a typed line is listed by its line; its next run replaces its result only as it ends, and never a command of the same name (#972)', () => {
  const runs = store();
  runs.begin(run('P1'), 'hive');
  runs.end('P1', 1, false);
  runs.begin(typed('P2', 'test'), 'hive');
  runs.end('P2', 3, false);
  assert.deepEqual(runs.list()[1], { ...typed('P2', 'test'), state: 'failed', startedAt: at(2), endedAt: at(3), exitCode: 3 });
  runs.begin(typed('P3', 'test'), 'hive');
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P1', 'failed'], ['P2', 'failed'], ['P3', 'running']]);
  runs.end('P3', 0, false);
  assert.deepEqual(runs.list().map((r) => [r.ptyId, r.state]), [['P1', 'failed'], ['P3', 'done']]);
});

test('past the bound, the finished line that ended first goes, from its own activity only, and no command does (#972)', () => {
  const runs = store();
  runs.begin(run('NAMED'), 'hive');
  runs.end('NAMED', 0, false);
  ran(runs, 'OTHER', 'line 1', { activityId: 'a2' });
  runs.begin(typed('SLOW', 'slow'), 'hive'); // the first to start, the last to end
  for (let i = 1; i <= FINISHED_LINES_MAX; i += 1) ran(runs, `P${i}`, `line ${i}`);
  runs.end('SLOW', 0, false);
  const left = runs.list().map((r) => r.ptyId);
  assert.deepEqual([left.includes('P1'), left.includes('P2'), left.includes('SLOW'), left.includes('OTHER'), left.includes('NAMED')], [false, true, true, true, true]);
  assert.equal(runs.list().filter((r) => r.activityId === 'a1' && r.line !== undefined).length, FINISHED_LINES_MAX);
});

test('the recents are a workspace\'s last typed lines, newest first, each once with its last start, whatever its activity; a command is none (#972)', () => {
  const runs = store();
  assert.deepEqual(runs.recentLines('hive'), []);
  runs.begin(run('P0'), 'hive');
  runs.begin(typed('P1', 'a'), 'hive');
  runs.begin(typed('P2', 'b', 'local:hive'), 'hive');
  runs.begin(typed('P3', 'a'), 'hive');
  runs.begin(typed('P4', 'c', 'a9'), 'site');
  assert.deepEqual(runs.recentLines('hive'), [{ line: 'a', lastRunAt: at(3) }, { line: 'b', lastRunAt: at(2) }]);
  assert.deepEqual(runs.recentLines('site'), [{ line: 'c', lastRunAt: at(4) }]);
});

test('the recents keep the newest lines up to their bound (#972)', () => {
  const runs = store();
  for (let i = 0; i <= RECENT_LINES_MAX; i += 1) ran(runs, `P${i}`, `line ${i}`);
  const lines = runs.recentLines('hive').map((r) => r.line);
  assert.deepEqual([lines.length, lines[0], lines.at(-1)], [RECENT_LINES_MAX, `line ${RECENT_LINES_MAX}`, 'line 1']);
});
