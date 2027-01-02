import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createDistros, type Distros, type DistrosDeps } from '../src/health/distro.js';
import type { PtyOwner } from '../src/health/pty-owners.js';
import type { DistroReading, ProcessRow, ProcessTable } from '../src/health/types.js';
import { type Machine, MachineError } from '../src/machine.js';
import { fakeMachine } from './fake-machine.js';
import { fakeLog } from './fakes.js';
import { NO_ORPHANS, noRecords } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const HOURS = 5 * 3_600_000; // how far the distro's clock is behind
const MEMORY = { used: 600, total: 1000 };
const row = (ptyId: string, cpuMs = 0): ProcessRow => ({ pid: 11, ppid: 1, startKey: 's', startedAt: NOW - HOURS - 7000, name: 'claude', cpuMs, ram: 10, ptyId });
const table = (rows: ProcessRow[], at = NOW - HOURS): ProcessTable => ({ at, cores: 2, ram: 50, bootId: 'boot-1', rows });
const owner = (id: string, machine: string): PtyOwner => ({ id, machine, activityId: `of-${id}`, role: 'session', isLive: true });

type Answer = (ids: readonly string[] | undefined) => DistroReading | undefined | Promise<DistroReading | undefined>;
const distro = (id: string, answer: Answer): Machine => ({ ...fakeMachine({ id }), health: async (asked) => answer(asked?.ptyIds) });

interface Rig { distros: Distros; lines: string[]; clock: { now: number }; limit: { value: number } }
function rig(machines: Machine[], over: Partial<DistrosDeps> = {}): Rig {
  const { log, lines } = fakeLog();
  const clock = { now: NOW };
  const limit = { value: 10 };
  const distros = createDistros({
    machines: () => machines, options: () => ({ linuxStallLimit: limit.value }), owners: () => ({ ptys: [owner('P1', 'wsl:X'), owner('P2', 'wsl:Y'), owner('P3', 'local')], running: new Set(), worktrees: new Set() }),
    records: noRecords(),
    cores: () => 16, log, now: () => clock.now, ...over,
  });
  return { distros, lines, clock, limit };
}

test('each connected distro has its own memory and pressure, high from the limit of that sample on; one not connected is not listed (#979)', async () => {
  const asked: unknown[] = [];
  const { distros, limit } = rig([
    distro('wsl:X', (ids) => { asked.push(ids); return { memory: MEMORY, stalled: 10 }; }), distro('wsl:Y', () => ({ memory: MEMORY, stalled: 9.99 })),
    distro('wsl:One', () => ({ memory: MEMORY })), distro('wsl:Off', () => undefined), fakeMachine({ id: 'wsl:NoHelper' }),
  ]);
  assert.equal(distros.health(), undefined, 'nothing before the first sample');
  await distros.sample();
  assert.deepEqual(distros.health(), [
    { machine: 'wsl:X', memory: MEMORY, pressure: 'high' }, { machine: 'wsl:Y', memory: MEMORY, pressure: 'normal' }, { machine: 'wsl:One', memory: MEMORY },
  ]);
  assert.deepEqual(asked, [undefined], 'a sample asks for no process');
  limit.value = 20;
  assert.equal(distros.health()?.[0]?.pressure, 'high', 'a saved limit counts at the next sample');
  await distros.sample();
  assert.equal(distros.health()?.[0]?.pressure, 'normal');
});

test('with none connected there is no list, never an empty one (#979)', async () => {
  const { distros, lines } = rig([distro('wsl:X', () => undefined)]);
  await distros.sample();
  assert.deepEqual([distros.health(), await distros.read(), distros.latest(), lines], [undefined, [{ activities: [], orphans: NO_ORPHANS }], [], []]);
});

test('a failed read keeps the distro listed with no figure, and is logged once, by its code alone, until it answers again (#979)', async () => {
  const next = { isFailing: true };
  const { distros, lines } = rig([distro('wsl:X', () => {
    if (next.isFailing) throw new MachineError('probe-secret', { code: 'machine_unavailable' });
    return { memory: MEMORY };
  })]);
  await distros.sample();
  await distros.sample();
  await distros.read();
  assert.deepEqual(distros.health(), [{ machine: 'wsl:X' }]);
  const line = 'WARN health: wsl:X did not answer: machine_unavailable';
  assert.deepEqual(lines, [line]);
  next.isFailing = false;
  await distros.sample();
  next.isFailing = true;
  await distros.sample();
  assert.deepEqual(lines, [line, line]);
});

test('a distro whose table alone keeps failing is logged once, whatever its samples answer (#979)', async () => {
  const { distros, lines } = rig([distro('wsl:X', (ids) => {
    if (ids !== undefined) throw new MachineError('no', { code: 'bad_frame' });
    return { memory: MEMORY };
  })]);
  for (let i = 0; i < 3; i += 1) {
    await distros.read();
    await distros.sample();
  }
  assert.deepEqual(lines, ['WARN health: wsl:X did not answer: bad_frame']);
});

test('a failed table never silences a later failure of the memory, nor one after the distro came back (#979)', async () => {
  const next: { table: 'fails' | 'off'; memory: 'fails' | 'answers' } = { table: 'fails', memory: 'answers' };
  const { distros, lines } = rig([distro('wsl:X', (ids) => {
    if (ids !== undefined && next.table === 'off') return undefined;
    if (ids !== undefined || next.memory === 'fails') throw new MachineError('no', { code: 'bad_frame' });
    return { memory: MEMORY };
  })]);
  const line = 'WARN health: wsl:X did not answer: bad_frame';
  await distros.read();
  await distros.sample();
  next.memory = 'fails';
  await distros.sample();
  await distros.sample();
  assert.deepEqual(lines, [line, line], 'nobody asked for a table meanwhile');
  next.table = 'off';
  await distros.read(); // its helper ended: the next one's failures are new
  next.table = 'fails';
  await distros.read();
  assert.deepEqual(lines, [line, line, line]);
});

// As the mux does: an aborted request rejects at once, whatever the far side is doing
const hanging = (id: string): Machine => ({
  ...fakeMachine({ id }),
  health: (_ids, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new MachineError('the request was cancelled', { code: 'ABORT_ERR' }))); }),
});

test('a call that never answers ends at the limit, and costs the other distro nothing (#979)', async (t: TestContext) => {
  const alive = setInterval(() => undefined, 1000); // the limit's own timer does not hold the process
  t.after(() => clearInterval(alive));
  const { distros, lines } = rig([hanging('wsl:X'), distro('wsl:Y', () => ({ table: table([row('P2')]) }))], { limitMs: 20 });
  const [stuck, read] = await distros.read();
  assert.deepEqual([stuck, read?.activities.map(({ activityId }) => activityId)], [{ activities: [], orphans: NO_ORPHANS }, ['of-P2']]);
  assert.deepEqual(lines, ['WARN health: wsl:X did not answer: timeout']);
});

test('each distro is asked about its own ptys, and answers on the host\'s clock and cores, hours off as its own may be (#979)', async () => {
  const asked: unknown[] = [];
  const next = { cpuMs: 0, at: NOW - HOURS };
  const { distros, clock } = rig([distro('wsl:X', (ids) => {
    asked.push(ids);
    return { table: table([row('P1', next.cpuMs)], next.at) };
  })]);
  const [first] = await distros.read();
  assert.deepEqual([first?.at, first?.ram, first?.distros], [NOW, 50, [{ machine: 'wsl:X', at: NOW, bootId: 'boot-1' }]]);
  assert.deepEqual(first?.activities[0]?.processes.map(({ pid, startedAt }) => [pid, startedAt]), [[11, NOW - 7000]], 'it has run for 7 s');
  clock.now += 2999;
  await distros.read();
  assert.deepEqual(asked, [['P1']], 'a table serves 3 s');
  clock.now = NOW + 5000;
  Object.assign(next, { cpuMs: 2000, at: NOW - 3 * HOURS }); // the distro's clock was set back meanwhile
  const [second] = await distros.read();
  assert.equal(second?.activities[0]?.cpu, 2.5, '2 s of cpu in 5 s, over the host\'s 16 cores');
});

test('latest() has the tables of the distros still listed: one that disconnected is out, and comes back with none (#979)', async () => {
  const next: { reading?: DistroReading } = { reading: { memory: MEMORY, table: table([row('P1')]) } };
  const { distros } = rig([distro('wsl:X', () => next.reading)]);
  await distros.sample();
  assert.deepEqual(distros.latest(), [], 'no table was read yet');
  await distros.read();
  assert.equal(distros.latest().length, 1);
  next.reading = undefined;
  await distros.sample();
  assert.deepEqual([distros.latest(), distros.health()], [[], undefined]);
  next.reading = { memory: MEMORY };
  await distros.sample();
  assert.deepEqual([distros.latest(), distros.health()?.length], [[], 1], 'what it ran before the restart is not what runs now');
});

test('an end that throws or passes its time is failed, and so is one on a distro nobody uses (#981)', async (t) => {
  const alive = setInterval(() => undefined, 1000);
  t.after(() => clearInterval(alive));
  const target = { pid: 11, startKey: 's', ptyId: 'E', bootId: 'boot-1' };
  const X: Machine = { ...fakeMachine({ id: 'wsl:X' }), endProcess: async () => { throw new MachineError('probe-secret', { code: 'machine_unavailable' }); } };
  const Y: Machine = {
    ...fakeMachine({ id: 'wsl:Y' }),
    endProcess: (_target, _asked, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new MachineError('cancelled', { code: 'ABORT_ERR' }))); }),
  };
  const { distros } = rig([X, Y], { endLimitMs: 20 });
  assert.deepEqual([await distros.end('wsl:X', target), await distros.end('wsl:Y', target), await distros.end('wsl:Z', target)], ['failed', 'failed', 'failed']);
});
