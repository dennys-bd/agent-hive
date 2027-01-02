import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseConfig } from '../src/config.js';
import type { Config } from '../src/types.js';
import type { LoopStats } from '../src/health/daemon-stats.js';
import { healthOptions } from '../src/health/options.js';
import { createSampler, type HealthWorker, type Sampler, startHealthWorker } from '../src/health/sampler.js';
import { type HealthOwners, NO_OWNERS, type PtyOwner } from '../src/health/pty-owners.js';
import type { MachineReading, ProcessTable } from '../src/health/types.js';
import { combConfig, fakeLog, LOCAL_STAGES } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { tempDir } from './temp-dir.js';
import { NO_ORPHANS, noRecords } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const EVERY = 10_000;
const FIGURES = { cores: 4, diskFree: 700, memory: { used: 600, total: 1000 }, swap: { used: 0, total: 0 } };
const READING: MachineReading = { ...FIGURES, cpuTicks: { busy: 100, total: 400 }, rss: 50, stalled: 9.99 };
const LATER: MachineReading = { ...READING, cpuTicks: { busy: 150, total: 600 } }; // 50 busy of the 200 since

interface Rig { sampler: Sampler; workers: FakeHealthWorker[]; lines: string[]; limit: { value: number }; refuse: { next: boolean }; owners: { now: HealthOwners }; tick(): void }

function rig(t: TestContext): Rig {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
  const workers: FakeHealthWorker[] = [];
  const { log, lines } = fakeLog();
  const limit = { value: 10 };
  const refuse = { next: false };
  const owners = { now: NO_OWNERS };
  const startWorker = (): HealthWorker => {
    if (refuse.next) throw new Error('no thread');
    const fake = new FakeHealthWorker();
    workers.push(fake);
    return asWorker(fake);
  };
  const sampler = createSampler({ home: 'home', platform: 'linux', startWorker, options: () => ({ linuxStallLimit: limit.value }), owners: () => owners.now, records: noRecords(), distros: () => [], log, now: () => Date.now() });
  t.after(() => sampler.stop());
  return { sampler, workers, lines, limit, refuse, owners, tick: () => t.mock.timers.tick(EVERY) };
}

const newest = (workers: FakeHealthWorker[]): FakeHealthWorker => {
  const last = workers.at(-1);
  assert.ok(last !== undefined, 'a worker was started');
  return last;
};
const warnings = (lines: string[]): string[] => lines.filter((line) => line.startsWith('WARN'));

test('before the first answer there is no figure, but the daemon\'s own are there (#975)', (t) => {
  const { sampler, workers } = rig(t);
  sampler.start();
  assert.equal(newest(workers).asked, 1, 'asked at once, not after 10 s');
  assert.equal(newest(workers).listenersAtUnref, 3, 'unref comes after the listeners, or the message one holds the process');
  const { machine, daemon, history } = sampler.snapshot();
  assert.deepEqual([machine, history], [{ platform: 'linux' }, { cpu: [], memory: [], swap: [] }]);
  assert.equal(daemon.pid, process.pid);
  assert.ok(daemon.uptime > 0);
  assert.equal(daemon.rss, undefined);
});

test('the first sample has no cpu, since the average since boot would be a wrong number; the second has it (#975)', (t) => {
  const { sampler, workers, tick } = rig(t);
  sampler.start();
  const worker = newest(workers);
  worker.answer(READING);
  const first = sampler.snapshot();
  assert.deepEqual(first.machine, { platform: 'linux', ...FIGURES, cpu: undefined, pressure: 'normal' });
  assert.equal(first.daemon.rss, 50);
  assert.deepEqual(first.history, { cpu: [], memory: [{ at: NOW, value: 600 }], swap: [{ at: NOW, value: 0 }] });
  tick();
  assert.equal(worker.asked, 2);
  worker.answer(LATER);
  const second = sampler.snapshot();
  assert.equal(second.machine.cpu, 25);
  assert.deepEqual(second.history, {
    cpu: [{ at: NOW + EVERY, value: 25 }], memory: [{ at: NOW, value: 600 }, { at: NOW + EVERY, value: 600 }], swap: [{ at: NOW, value: 0 }, { at: NOW + EVERY, value: 0 }],
  });
  tick();
  worker.answer(LATER); // the same ticks: no cpu, never NaN
  assert.equal(sampler.snapshot().machine.cpu, undefined);
  assert.equal(sampler.snapshot().history.cpu.length, 1);
});

test('swap has a history of its own, with no point for a reading without swap (#984)', (t) => {
  const { sampler, workers, tick } = rig(t);
  sampler.start();
  const worker = newest(workers);
  worker.answer({ ...READING, swap: { used: 30, total: 100 } });
  tick();
  worker.answer({ ...LATER, swap: undefined });
  assert.deepEqual(sampler.snapshot().history.swap, [{ at: NOW, value: 30 }]);
  assert.equal(sampler.snapshot().history.memory.length, 2);
  tick();
  worker.answer({ ...LATER, swap: { used: 50, total: 100 } });
  assert.deepEqual(sampler.snapshot().history.swap, [{ at: NOW, value: 30 }, { at: NOW + 2 * EVERY, value: 50 }]);
});

test('the pressure is the system\'s own word, or the stall figure against the limit of that sample (#975)', (t) => {
  const { sampler, workers, limit, tick } = rig(t);
  sampler.start();
  const pressureOf = (reading: MachineReading): string | undefined => {
    newest(workers).answer(reading);
    const { pressure } = sampler.snapshot().machine;
    tick();
    return pressure;
  };
  assert.equal(pressureOf(READING), 'normal');
  assert.equal(pressureOf({ ...READING, stalled: 10 }), 'high');
  limit.value = 5; // a saved setting counts at the next sample
  assert.equal(pressureOf(READING), 'high');
  assert.equal(pressureOf({ ...READING, stalled: undefined }), undefined);
  assert.equal(pressureOf({ ...READING, stalled: undefined, pressure: 'high' }), 'high');
});

test('a worker that does not answer is replaced at the next tick, its figures dropped and the history kept (#975)', (t) => {
  const { sampler, workers, lines, tick } = rig(t);
  sampler.start();
  const first = newest(workers);
  first.answer(READING);
  tick();
  tick(); // the second question had no answer
  assert.equal(workers.length, 2);
  assert.equal(first.ended, true);
  const { machine, history } = sampler.snapshot();
  assert.deepEqual([machine, history.memory.length], [{ platform: 'linux' }, 1], 'an old pressure is never served');
  first.answer(READING);
  assert.equal(sampler.snapshot().machine.memory, undefined, 'a late answer of the replaced worker counts for nothing');
  newest(workers).answer(LATER);
  assert.deepEqual([sampler.snapshot().machine.cpu, sampler.snapshot().history.memory.length], [25, 2]);
  assert.deepEqual(lines, ['WARN health: the sampling thread failed: no answer in 10 s', 'INFO health: the sampling thread answers again']);
});

test('an error or an exit drops the figures at once, and the next tick starts a new worker (#975)', (t) => {
  const { sampler, workers, lines, tick } = rig(t);
  sampler.start();
  newest(workers).answer(READING);
  newest(workers).fail('boom');
  assert.equal(sampler.snapshot().machine.memory, undefined);
  assert.equal(workers.length, 1);
  tick();
  assert.equal(workers.length, 2);
  newest(workers).leave(3);
  tick();
  assert.equal(workers.length, 3);
  assert.deepEqual(warnings(lines), ['WARN health: the sampling thread failed: boom'], 'only the first of a row is logged');
  newest(workers).answer(READING);
  newest(workers).leave(3);
  assert.equal(warnings(lines).at(-1), 'WARN health: the sampling thread failed: it exited (3)');
  assert.equal(sampler.snapshot().history.memory.length, 2);
});

test('a thread that cannot start is the same failure, tried again every 10 s (#975)', (t) => {
  const { sampler, workers, lines, refuse, tick } = rig(t);
  refuse.next = true;
  sampler.start();
  tick();
  assert.deepEqual([workers.length, warnings(lines)], [0, ['WARN health: the sampling thread failed: no thread']]);
  refuse.next = false;
  tick();
  newest(workers).answer(READING);
  assert.equal(sampler.snapshot().machine.cores, 4);
});

test('stop ends the timer and the worker, and its exit is no failure; twice, or before a start, it does nothing (#975)', async (t) => {
  const { sampler, workers, lines, tick } = rig(t);
  await sampler.stop();
  sampler.start();
  const worker = newest(workers);
  await sampler.stop();
  await sampler.stop();
  tick();
  assert.deepEqual([worker.ended, worker.asked, workers.length, lines], [true, 1, 1, []]);
});

test('the event loop\'s figures are the last window\'s: none before the first tick, one take per tick, and stop ends the monitor (#975)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const calls: string[] = [];
  const loopStats = (): LoopStats => ({ take: () => { calls.push('take'); return { mean: calls.length, p99: 9 }; }, stop: () => { calls.push('stop'); } });
  const sampler = createSampler({ home: 'home', platform: 'linux', startWorker: () => asWorker(new FakeHealthWorker()), options: () => healthOptions(undefined), owners: () => NO_OWNERS, records: noRecords(), distros: () => [], loopStats, log: fakeLog().log, now: () => NOW });
  sampler.start();
  assert.equal(sampler.snapshot().daemon.eventLoop, undefined);
  t.mock.timers.tick(EVERY);
  assert.deepEqual(sampler.snapshot().daemon.eventLoop, { mean: 1, p99: 9 });
  t.mock.timers.tick(EVERY);
  assert.deepEqual(sampler.snapshot().daemon.eventLoop, { mean: 2, p99: 9 });
  await sampler.stop();
  assert.deepEqual(calls, ['take', 'take', 'stop']);
});

test('with no way to start a thread nothing starts, and the snapshot still answers (#975)', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { log, lines } = fakeLog();
  const sampler = createSampler({ home: 'home', platform: 'darwin', startWorker: undefined, options: () => healthOptions(undefined), owners: () => NO_OWNERS, records: noRecords(), distros: () => [], log, now: () => NOW });
  sampler.start();
  t.mock.timers.tick(EVERY);
  assert.deepEqual([sampler.snapshot().machine, lines], [{ platform: 'darwin' }, []]);
});

const configOf = (linuxStallLimit: number): Config => parseConfig(combConfig({ stages: LOCAL_STAGES, linuxStallLimit }));

test('the Linux limit is the config\'s, and 10 while there is no config (#976)', () => {
  assert.deepEqual(healthOptions(configOf(25)), { linuxStallLimit: 25 });
  assert.deepEqual(healthOptions(undefined), { linuxStallLimit: 10 });
});

test('a saved limit is what the next sample reads the pressure against, with no new worker (#976)', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
  const fake = new FakeHealthWorker();
  let starts = 0;
  let config = configOf(10);
  const startWorker = (): HealthWorker => {
    starts += 1;
    return asWorker(fake);
  };
  const sampler = createSampler({ home: 'home', platform: 'linux', startWorker, options: () => healthOptions(config), owners: () => NO_OWNERS, records: noRecords(), distros: () => [], log: fakeLog().log, now: () => Date.now() });
  t.after(() => sampler.stop());
  sampler.start();
  fake.answer({ ...READING, stalled: 12 });
  assert.equal(sampler.snapshot().machine.pressure, 'high');
  config = configOf(25); // what a save does to the live config
  t.mock.timers.tick(EVERY);
  fake.answer({ ...LATER, stalled: 12 });
  assert.deepEqual([sampler.snapshot().machine.pressure, starts], ['normal', 1]);
});

test('the sampler gets its first figures from the real thread (#975)', async (t) => {
  const { log, lines } = fakeLog();
  const sampler = createSampler({ home: await tempDir(t, 'health-'), platform: process.platform, startWorker: startHealthWorker, options: () => healthOptions(undefined), owners: () => NO_OWNERS, records: noRecords(), distros: () => [], log, now: Date.now });
  t.after(() => sampler.stop());
  sampler.start();
  const deadline = Date.now() + 9000; // under the 10 s of a second question
  while (sampler.snapshot().machine.cores === undefined && Date.now() < deadline) await sleep(20);
  const { machine, daemon, history } = sampler.snapshot();
  assert.ok(machine.memory !== undefined && machine.diskFree !== undefined && daemon.rss !== undefined, JSON.stringify({ machine, lines }));
  assert.equal(history.memory.length, 1);
});

const HIGH: MachineReading = { ...READING, stalled: 50 };
const owner = (id: string, activityId: string, machine = 'local'): PtyOwner => ({ id, machine, activityId, role: 'session', isLive: true });
const OWNERS: HealthOwners = { ptys: [owner('P1', 'busy'), owner('P2', 'small'), owner('P3', 'large')], running: new Set(['busy']), worktrees: new Set() };
const table = (at: number): ProcessTable => ({
  at, cores: 4, ram: 500, rows: [['P1', 300], ['P2', 20], ['P3', 80]].map(([ptyId, ram], i) => ({ pid: i + 1, ppid: 0, startKey: 's', startedAt: 1, name: 'claude', cpuMs: 0, ram: Number(ram), ptyId: String(ptyId) })),
});
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

test('with normal pressure and no request no table is taken (#978)', (t) => {
  const { sampler, workers, tick } = rig(t);
  sampler.start();
  for (const reading of [READING, LATER]) {
    newest(workers).answer(reading);
    tick();
  }
  assert.deepEqual([newest(workers).tables, sampler.snapshot().notRunning], [[], undefined]);
});

test('pressure that turns high takes one table, and the snapshot names what is not running, the largest first, until it is normal again (#978)', async (t) => {
  const { sampler, workers, owners, tick } = rig(t);
  owners.now = OWNERS;
  sampler.start();
  const worker = newest(workers);
  worker.answer(HIGH);
  assert.deepEqual([worker.tables.length, sampler.snapshot().notRunning], [1, undefined]);
  worker.answerTable(table(NOW));
  await settled();
  assert.deepEqual(sampler.snapshot().notRunning, { at: NOW, activities: [{ activityId: 'large', ram: 80 }, { activityId: 'small', ram: 20 }] });
  tick();
  worker.answer(HIGH);
  assert.equal(worker.tables.length, 1, 'staying high takes no second');
  owners.now = { ...OWNERS, running: new Set(['busy', 'large']) };
  assert.deepEqual(sampler.snapshot().notRunning?.activities, [{ activityId: 'small', ram: 20 }], 'one that started again is not named');
  tick();
  worker.answer(READING);
  assert.equal(sampler.snapshot().notRunning, undefined);
});

test('a table that failed under high pressure is asked for again at the next reading (#978)', async (t) => {
  const { sampler, workers, tick } = rig(t);
  sampler.start();
  const worker = newest(workers);
  worker.answer(HIGH);
  worker.answerTable();
  await settled();
  tick();
  worker.answer(HIGH);
  assert.equal(worker.tables.length, 2);
});

test('a request takes a table from the thread, and one left without an answer ends with the thread (#978)', async (t) => {
  const { sampler, workers, owners, lines } = rig(t);
  owners.now = OWNERS;
  assert.deepEqual(await sampler.processes(), { activities: [], orphans: NO_ORPHANS }, 'before the start there is no thread');
  sampler.start();
  const first = sampler.processes();
  newest(workers).answerTable(table(NOW));
  const snapshot = await first;
  assert.deepEqual([snapshot.at, snapshot.ram, snapshot.activities.map(({ activityId, ram }) => [activityId, ram])], [NOW, 500, [['busy', 300], ['small', 20], ['large', 80]]]);
  t.mock.timers.tick(5000);
  const second = sampler.processes();
  await sampler.stop();
  assert.deepEqual([await second, lines], [{ activities: [], orphans: NO_ORPHANS }, []]);
});

test('the host\'s table is asked only for the host\'s ptys (#979)', async (t) => {
  const { sampler, workers, owners } = rig(t);
  owners.now = { ...OWNERS, ptys: [...OWNERS.ptys, owner('D1', 'far', 'wsl:X')] };
  sampler.start();
  const reading = sampler.processes();
  newest(workers).answerTable(table(NOW));
  await reading;
  assert.deepEqual(newest(workers).tables, [[{ id: 'P1' }, { id: 'P2' }, { id: 'P3' }]]);
});
