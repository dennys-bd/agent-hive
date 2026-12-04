import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type CleanDeps, cleanExperiment, leftovers, taskActivities } from '../../src/benchmark/clean.js';
import type { RunningDaemon } from '../../src/benchmark/daemon.js';
import { aggregate } from '../../src/benchmark/report.js';
import { renderReport } from '../../src/benchmark/report-md.js';
import { STATE_FILE } from '../../src/benchmark/run-home.js';
import { readMarker, writeMarker } from '../../src/benchmark/run-mode.js';
import { CONFIG_FILE } from '../../src/config.js';
import type { BenchRunStatus, CleanExperimentScope, Experiment } from '../../src/types.js';
import { fakeLog } from '../fakes.js';
import { tempDir } from '../temp-dir.js';
import { deepFreeze, experiment, fakeChild, run, runMarker } from './fixtures.js';

const SCOPE: CleanExperimentScope = { session: true, transcripts: true };

// A run's state.json: its task activities, each with the record naming its task, and the workspace's local activity, which is no task's
const stateOf = (ids: readonly string[]): unknown => ({
  activities: [...ids.map((id) => ({ id, kind: 'task', workspace: 'hive' })), { id: 'local:hive', kind: 'local', workspace: 'hive' }],
  activityRecords: ids.map((id, i) => ({ id, taskIds: [`local:${i + 1}`], sessions: [] })),
});

interface Booted { home: string; frozen?: boolean; deleteActivity: unknown; cleanExperiment: unknown }
interface Rig { e: Experiment; homes: Record<string, string>; booted: Booted[]; deleted: string[]; stopped: string[]; released: string[]; lines: string[]; deps: CleanDeps }
interface RigRun { status: BenchRunStatus; activities: string[] }

// Each run's home is a temp folder with its marker, a config whose own scope differs from the card's (nonAutoTasks on) and a state.json.
// boot records what the daemon would read; the client reads the home's state.json as the daemon's first frame and records each delete
async function rig(t: TestContext, runs: Record<string, RigRun>, o: { failDelete?: string; failBoot?: string; up?: string } = {}): Promise<Rig> {
  const dir = await tempDir(t, 'bench-clean-');
  const homes: Record<string, string> = {};
  for (const [token, r] of Object.entries(runs)) {
    const home = join(dir, token);
    await mkdir(home);
    await writeMarker(home, runMarker({ token }));
    await writeFile(join(home, CONFIG_FILE), JSON.stringify({ prefix: 'run', deleteActivity: { session: false, transcripts: false, nonAutoTasks: true } }));
    await writeFile(join(home, STATE_FILE), JSON.stringify(stateOf(r.activities)));
    homes[token] = home;
  }
  const e = deepFreeze(experiment({ status: 'done', rounds: [{ n: 1, runs: Object.entries(runs).map(([token, r]) => run(token, { status: r.status, home: homes[token] })) }] }));
  const booted: Booted[] = [];
  const deleted: string[] = [];
  const stopped: string[] = [];
  const released: string[] = [];
  const { log, lines } = fakeLog();
  const deps: CleanDeps = {
    log,
    released: async (home, work) => { released.push(home); return work(); },
    address: async (home) => (o.up !== undefined && home === homes[o.up] ? { port: 5000, secret: 'c'.repeat(64) } : undefined),
    boot: async (home): Promise<RunningDaemon> => {
      const config = JSON.parse(await readFile(join(home, CONFIG_FILE), 'utf8')) as Record<string, unknown>;
      booted.push({ home, frozen: (await readMarker(home))?.frozen, deleteActivity: config.deleteActivity, cleanExperiment: config.cleanExperiment });
      if (o.failBoot !== undefined && home === homes[o.failBoot]) throw new Error('the daemon exited with 1');
      return { home, address: { port: 6001, secret: 'b'.repeat(64) }, child: fakeChild().child };
    },
    stop: async (daemon) => { stopped.push(daemon.home); },
    client: (daemon) => ({
      payload: async () => JSON.parse(await readFile(join(daemon.home, STATE_FILE), 'utf8')) as Record<string, unknown>,
      deleteActivity: async (id) => {
        if (id === o.failDelete) throw new Error(`POST /activities/${id}/delete: HTTP 500: unexpected`);
        deleted.push(id);
      },
    }),
  };
  return { e, homes, booted, deleted, stopped, released, lines, deps };
}

test('taskActivities lists the task activities with their task, skips a local one and reads anything else as nothing (#1110)', () => {
  assert.deepEqual(taskActivities(stateOf(['a1', 'a2'])), [{ id: 'a1', task: 'local:1' }, { id: 'a2', task: 'local:2' }]);
  assert.deepEqual(taskActivities({ activities: [{ id: 'x', kind: 'task' }, 'junk', { kind: 'task' }] }), [{ id: 'x' }], 'no record: no task');
  for (const state of [undefined, null, [], 'state', { activities: 'none' }]) assert.deepEqual(taskActivities(state), [], JSON.stringify(state));
});

test("leftovers counts the task activities each finished run's state.json holds, in run order; a run in progress, one with none and one with no state.json are left out (#1110)", async (t) => {
  const r = await rig(t, { aaaa1: { status: 'done', activities: ['a1', 'a2'] }, bbbb1: { status: 'running', activities: ['b1'] }, cccc1: { status: 'timeout', activities: [] }, dddd1: { status: 'error', activities: ['d1'] }, eeee1: { status: 'interrupted', activities: ['e1'] } });
  await rm(join(r.homes.dddd1, STATE_FILE));
  assert.deepEqual(await leftovers(r.e, r.deps), [{ token: 'aaaa1', activities: 2 }, { token: 'eeee1', activities: 1 }]);
  assert.deepEqual(r.lines, [], 'a missing state.json is nothing left, not an error');
  await writeFile(join(r.homes.aaaa1, STATE_FILE), '{ broken');
  assert.deepEqual(await leftovers(r.e, r.deps), [{ token: 'eeee1', activities: 1 }]);
  assert.deepEqual(r.lines, ["ERROR benchmark exp-1: run aaaa1's state.json unreadable (SyntaxError)"]);
});

test('cleanExperiment boots each finished run that holds activities frozen, with its config scoped to the card, force-deletes every task activity and stops the daemon; a run in progress is skipped (#1110)', async (t) => {
  const r = await rig(t, { aaaa1: { status: 'done', activities: ['a1', 'a2'] }, bbbb1: { status: 'waiting', activities: ['b1'] }, cccc1: { status: 'interrupted', activities: ['c1'] }, dddd1: { status: 'timeout', activities: [] } });
  assert.deepEqual(await cleanExperiment(r.e, SCOPE, r.deps), { cleaned: ['aaaa1', 'cccc1'], skipped: ['bbbb1'], failed: [] });
  assert.deepEqual(r.booted.map((b) => b.home), [r.homes.aaaa1, r.homes.cccc1], 'one at a time, in run order; none for a run with nothing left');
  for (const b of r.booted) {
    assert.equal(b.frozen, true, 'the marker is frozen before the boot');
    assert.deepEqual(b.deleteActivity, { session: true, transcripts: true, nonAutoTasks: true }, "the card's switches, the run's nonAutoTasks kept");
    assert.deepEqual(b.cleanExperiment, SCOPE, 'written too, so a run home from before the key parses');
  }
  assert.deepEqual(r.deleted, ['a1', 'a2', 'c1'], 'the task activities only: the local one stays');
  assert.deepEqual(r.stopped, [r.homes.aaaa1, r.homes.cccc1]);
  assert.deepEqual(r.released, [r.homes.aaaa1, r.homes.cccc1], "each run goes through the run window's release");
  assert.deepEqual(r.lines, []);
});

test('a refused delete lands in failed with its task and the rest goes on; a boot that fails, or a daemon already up on the home, fails that run alone; the daemon stops after a failure too (#1110)', async (t) => {
  const r = await rig(t, { aaaa1: { status: 'done', activities: ['a1', 'a2'] }, bbbb1: { status: 'error', activities: ['b1'] }, cccc1: { status: 'done', activities: ['c1'] }, dddd1: { status: 'done', activities: ['d1'] } }, { failDelete: 'a1', failBoot: 'bbbb1', up: 'cccc1' });
  assert.deepEqual(await cleanExperiment(r.e, SCOPE, r.deps), {
    cleaned: ['dddd1'], skipped: [],
    failed: [{ token: 'aaaa1', task: 'local:1', code: 'delete' }, { token: 'bbbb1', code: 'boot' }, { token: 'cccc1', code: 'live' }],
  });
  assert.deepEqual(r.deleted, ['a2', 'd1']);
  assert.deepEqual(r.stopped, [r.homes.aaaa1, r.homes.dddd1], "a run whose boot failed has no daemon; one already up is not this cleanup's");
  assert.equal(r.lines.length, 3);
  assert.match(r.lines[0], /^ERROR benchmark exp-1: cleanup of run aaaa1 task local:1: delete \(POST \/activities\/a1\/delete: HTTP 500/);
  assert.match(r.lines[1], /^ERROR benchmark exp-1: cleanup of run bbbb1: boot \(the daemon exited with 1\)$/);
  assert.match(r.lines[2], /^ERROR benchmark exp-1: cleanup of run cccc1: live \(/);
});

test('the cleanup changes nothing the report reads: the experiment is only read and its report renders the same after (#1110)', async (t) => {
  const r = await rig(t, { aaaa1: { status: 'done', activities: ['a1'] } });
  const before = renderReport(r.e, aggregate(r.e, 'in', 0));
  await cleanExperiment(r.e, SCOPE, r.deps); // deepFreeze: any write into the experiment throws here
  assert.equal(renderReport(r.e, aggregate(r.e, 'in', 0)), before);
});

test("a daemon that boots in setup mode (its first frame has no activities) fails the run with read, never reads as cleaned (#1110)", async (t) => {
  const r = await rig(t, { aaaa1: { status: 'done', activities: ['a1'] } });
  const deps: CleanDeps = { ...r.deps, client: () => ({ payload: async () => ({ setup: true }), deleteActivity: async () => undefined }) };
  assert.deepEqual(await cleanExperiment(r.e, SCOPE, deps), { cleaned: [], skipped: [], failed: [{ token: 'aaaa1', code: 'read' }] });
  assert.deepEqual(r.stopped, [r.homes.aaaa1]);
});
