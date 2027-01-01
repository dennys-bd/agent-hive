// The processes without an activity in the sampler (#981): listed from the host's and the distros' tables, whose every reading prunes the records.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { PtyOwner } from '../src/health/pty-owners.js';
import type { HealthRecords, PtyRecord } from '../src/health/pty-records.js';
import { createSampler, type Sampler } from '../src/health/sampler.js';
import type { ProcessRow, ProcessTable } from '../src/health/types.js';
import type { AskedPtys, Machine } from '../src/machine.js';
import { fakeMachine } from './fake-machine.js';
import { fakeLog } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { noRecords } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const EVERY = 10_000;
const X = 'wsl:X';
const row = (pid: number, ptyId: string, ram: number): ProcessRow => ({ pid, ppid: 1, startKey: `s${pid}`, startedAt: 1, name: 'node', cpuMs: 0, ram, ptyId, tag: ptyId });
const table = (rows: ProcessRow[], bootId?: string): ProcessTable => ({ at: NOW, cores: 4, ram: 100, rows, ...(bootId === undefined ? {} : { bootId }) });
const record = (id: string, machine: string, over: Partial<PtyRecord> = {}): PtyRecord => ({ id, machine, startedAt: 1, exitedAt: 2, ...over });
const LIVE: PtyOwner = { id: 'L', machine: 'local', activityId: 'a', role: 'session', isLive: true };

interface Rig {
  sampler: Sampler; worker: FakeHealthWorker; asked: (AskedPtys | undefined)[]; pruned: unknown[][]; booted: string[][]; due: Set<string>;
  ends: unknown[][]; far: { isOff: boolean; tableFails: boolean }; tick(): void;
}
function rig(t: TestContext, platform: NodeJS.Platform = 'linux'): Rig {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
  const worker = new FakeHealthWorker();
  const [asked, pruned, booted, due] = [[] as (AskedPtys | undefined)[], [] as unknown[][], [] as string[][], new Set<string>()];
  const far = { isOff: false, tableFails: false };
  const ends: unknown[][] = [];
  const records: HealthRecords = noRecords({
    ended: (machine) => {
      if (machine === 'local') return [record('E', 'local', { pid: 7 }), record('L', 'local')];
      return machine === X ? [record('D', X), record('D', X, { startedAt: 2, exitedAt: 3 })] : [];
    },
    booted: (...args) => { booted.push(args); },
    prune: (machine, read) => { pruned.push([machine, read?.rows.length]); due.delete(machine); },
    isDue: (machine) => due.has(machine),
  });
  const distro: Machine = {
    ...fakeMachine({ id: X }),
    health: async (of) => {
      asked.push(of);
      if (far.isOff) return undefined;
      return { bootId: 'boot-1', ...(of === undefined || far.tableFails ? {} : { table: table([row(20, 'D', 30)], 'boot-1') }) };
    },
    endProcess: async (target, of) => {
      ends.push([target, of]);
      return far.isOff ? undefined : 'ended';
    },
  };
  const sampler = createSampler({
    home: 'home', platform, startWorker: () => asWorker(worker), options: () => ({ linuxStallLimit: 10 }), records, distros: () => [distro], log: fakeLog().log, now: () => Date.now(),
    owners: () => ({ ptys: [LIVE], running: new Set(), worktrees: new Set() }),
  });
  t.after(() => sampler.stop());
  return { sampler, worker, asked, pruned, booted, due, ends, far, tick: () => t.mock.timers.tick(EVERY) };
}
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

test('the ended ptys go with the question, and what they left comes back from the host and the distro, the largest first (#981)', async (t) => {
  const { sampler, worker, asked, pruned } = rig(t);
  sampler.start();
  const reading = sampler.processes();
  worker.answerTable(table([row(10, 'E', 10), row(11, 'L', 50), row(12, 'E', 40)]));
  const { activities, orphans } = await reading;
  assert.deepEqual([worker.tables, worker.endedAsked], [[[{ id: 'L' }]], [[{ id: 'E', span: { pid: 7, from: 1, to: 2 } }, { id: 'L' }]]]);
  assert.deepEqual(asked.at(-1), { ptyIds: [], endedIds: ['D'] }, 'two starts of one id are one');
  assert.deepEqual(activities.map(({ processes }) => processes.map(({ pid }) => pid)), [[11]]);
  assert.deepEqual(orphans.processes.map(({ machine, pid, bootId, endedAt }) => [machine, pid, bootId, endedAt]), [['local', 12, undefined, 2], [X, 20, 'boot-1', 3], ['local', 10, undefined, 2]]);
  assert.equal(orphans.isPartial, false);
  assert.deepEqual(pruned.map(([machine, rows]) => `${String(machine)} ${String(rows)}`).sort(), ['local 3', `${X} 1`]);
});

test('on a Windows host the list is partial, read or not (#981)', async (t) => {
  const { sampler, worker, far } = rig(t, 'win32');
  far.isOff = true;
  sampler.start();
  const failed = sampler.processes();
  worker.answerTable();
  assert.deepEqual(await failed, { activities: [], orphans: { processes: [], isPartial: true } });
  const read = sampler.processes();
  worker.answerTable(table([row(10, 'E', 10)]));
  assert.deepEqual((await read).orphans.isPartial, true);
});

test('each sample hands the distro\'s boot id to the records; a failed table counts as a try, a distro not connected does not (#981)', async (t) => {
  const { sampler, worker, pruned, booted, far } = rig(t);
  sampler.start();
  await settled();
  assert.deepEqual(booted, [[X, 'boot-1']]);
  far.tableFails = true;
  const failed = sampler.processes();
  worker.answerTable();
  await failed;
  assert.deepEqual(pruned.map(([machine]) => machine).sort(), ['local', X]);
  assert.ok(pruned.every(([, rows]) => rows === undefined));
  far.isOff = true;
  const off = sampler.processes();
  worker.answerTable();
  await off;
  assert.equal(pruned.length, 3, 'only the host\'s was tried');
});

test('a machine that is due gets one table at a tick, with nobody asking; a distro waits until it is connected (#981)', async (t) => {
  const { sampler, worker, asked, due, far, tick } = rig(t);
  const tables = (): number => asked.filter((of) => of !== undefined).length;
  sampler.start();
  worker.answer({ cores: 4 });
  await settled();
  assert.deepEqual([worker.tables.length, tables()], [0, 0]);
  due.add('local').add(X);
  far.isOff = true;
  tick();
  worker.answer({ cores: 4 });
  await settled();
  assert.deepEqual([worker.tables.length, tables()], [1, 0]);
  worker.answerTable(table([]));
  await settled();
  far.isOff = false;
  for (let i = 0; i < 2; i += 1) {
    tick();
    worker.answer({ cores: 4 });
    await settled();
  }
  assert.deepEqual([worker.tables.length, tables()], [1, 1]);
});

const TARGET = { pid: 10, startKey: 's10', ptyId: 'E' };

test('an end goes to its machine with the ptys to look for, and the next list is a new table (#981)', async (t) => {
  const { sampler, worker, asked, ends } = rig(t);
  let answered = 0;
  const read = async (): Promise<void> => {
    const reading = sampler.processes();
    if (worker.tables.length > answered) { answered += 1; worker.answerTable(table([row(10, 'E', 10)])); }
    await reading;
  };
  sampler.start();
  await read();
  await read();
  assert.equal(worker.tables.length, 1, 'fresh');
  const ending = sampler.end('local', TARGET);
  await settled();
  worker.answerEnd('ended');
  assert.deepEqual([await ending, worker.ends], ['ended', [TARGET]]);
  await read();
  const distroTables = asked.filter((of) => of !== undefined).length;
  assert.deepEqual([worker.tables.length, distroTables], [2, 1], 'only the host\'s expired');
  const far = { pid: 20, startKey: 's20', ptyId: 'D', bootId: 'boot-1' };
  assert.equal(await sampler.end(X, far), 'ended');
  assert.deepEqual(ends, [[far, { ptyIds: [], endedIds: ['D'] }]]);
  await read();
  assert.equal(asked.filter((of) => of !== undefined).length, 2);
});

test('an id an activity owns, a live one and one of another machine are refused before anything is asked (#981)', async (t) => {
  const { sampler, worker, ends } = rig(t);
  sampler.start();
  for (const [machine, ptyId] of [['local', 'L'], ['local', 'D'], [X, 'E'], ['wsl:Y', 'D']]) {
    assert.equal(await sampler.end(machine, { ...TARGET, ptyId }), 'not_orphan', `${machine} ${ptyId}`);
  }
  assert.deepEqual([worker.ends, ends], [[], []]);
});

test('ends run one at a time, and a distro not connected fails its own (#981)', async (t) => {
  const { sampler, worker, far } = rig(t);
  far.isOff = true;
  sampler.start();
  const [first, second] = [sampler.end('local', TARGET), sampler.end('local', { ...TARGET, pid: 12 })];
  const third = sampler.end(X, { ...TARGET, ptyId: 'D', bootId: 'boot-1' });
  await settled();
  assert.equal(worker.ends.length, 1);
  worker.answerEnd('failed');
  assert.equal(await first, 'failed');
  await settled();
  assert.deepEqual(worker.ends.map(({ pid }) => pid), [10, 12]);
  worker.answerEnd('ended');
  assert.deepEqual([await second, await third], ['ended', 'failed']);
});
