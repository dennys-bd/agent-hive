// The distros in the sampler (#979): their figures beside the machine's, never in them, and their tables joined with the host's.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { HealthOwners, PtyOwner } from '../src/health/pty-owners.js';
import { createSampler, type Sampler } from '../src/health/sampler.js';
import type { DistroReading, MachineReading, ProcessTable } from '../src/health/types.js';
import type { Machine } from '../src/machine.js';
import { fakeMachine } from './fake-machine.js';
import { fakeLog } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { NO_ORPHANS, noRecords } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const EVERY = 10_000;
const MEMORY = { used: 600, total: 1000 };
const READING: MachineReading = { cores: 4, memory: MEMORY, stalled: 1 };
const HIGH: MachineReading = { ...READING, stalled: 50 };
const owner = (id: string, machine: string, activityId: string): PtyOwner => ({ id, machine, activityId, role: 'session', isLive: true });
const OWNERS: HealthOwners = { ptys: [owner('P1', 'local', 'here'), owner('D1', 'wsl:X', 'far')], running: new Set(), worktrees: new Set() };
const table = (ptyId: string, ram: number, bootId?: string): ProcessTable =>
  ({ at: NOW, cores: 4, ram: ram * 2, rows: [{ pid: 11, ppid: 1, startKey: 's', startedAt: 1, name: 'claude', cpuMs: 0, ram, ptyId }], ...(bootId === undefined ? {} : { bootId }) });
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

interface Far { reading?: DistroReading; tableFails: boolean; asked: (readonly string[] | undefined)[] }
interface Rig { sampler: Sampler; worker: FakeHealthWorker; far: Far; tick(): void }

function rig(t: TestContext, hasThread = true): Rig {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
  const worker = new FakeHealthWorker();
  const far: Far = { reading: { memory: MEMORY, stalled: 50, table: table('D1', 200, 'boot-1') }, tableFails: false, asked: [] };
  const machine: Machine = {
    ...fakeMachine({ id: 'wsl:X' }),
    health: async (asked) => {
      far.asked.push(asked?.ptyIds);
      if (asked !== undefined && far.tableFails) throw new Error('no');
      return far.reading;
    },
  };
  const sampler = createSampler({
    home: 'home', platform: 'linux', startWorker: hasThread ? () => asWorker(worker) : undefined, options: () => ({ linuxStallLimit: 10 }),
    owners: () => OWNERS, records: noRecords(), distros: () => [machine], log: fakeLog().log, now: () => Date.now(),
  });
  t.after(() => sampler.stop());
  return { sampler, worker, far, tick: () => t.mock.timers.tick(EVERY) };
}

test('the distros are sampled at the start and at each tick, and a distro\'s high pressure is its own alone (#979)', async (t) => {
  const { sampler, worker, far, tick } = rig(t);
  assert.equal(sampler.snapshot().distros, undefined);
  sampler.start();
  worker.answer(READING);
  await settled();
  const { machine, distros, notRunning } = sampler.snapshot();
  assert.deepEqual(distros, [{ machine: 'wsl:X', memory: MEMORY, pressure: 'high' }]);
  assert.deepEqual([machine.pressure, notRunning, worker.tables], ['normal', undefined, []], 'no alert and no table for it');
  far.reading = undefined;
  tick();
  await settled();
  assert.deepEqual([sampler.snapshot().distros, far.asked], [undefined, [undefined, undefined]]);
});

test('a request reads the host and the distros at once and joins them; a distro that fails leaves the host\'s rows (#979)', async (t) => {
  const { sampler, worker, far } = rig(t);
  sampler.start();
  const reading = sampler.processes();
  worker.answerTable(table('P1', 300));
  const both = await reading;
  assert.deepEqual([both.ram, both.activities.map(({ activityId, ram }) => [activityId, ram]), both.distros], [1000, [['here', 300], ['far', 200]], [{ machine: 'wsl:X', at: NOW, bootId: 'boot-1' }]]);
  assert.deepEqual([worker.tables, far.asked], [[[{ id: 'P1' }]], [undefined, ['D1']]]);
  far.tableFails = true;
  t.mock.timers.tick(5000);
  const second = sampler.processes();
  worker.answerTable({ ...table('P1', 300), at: NOW + 5000 });
  const host = await second;
  assert.deepEqual([host.ram, host.activities.map(({ activityId }) => activityId), host.distros], [600, ['here'], undefined]);
});

test('under the machine\'s high pressure a waiting distro activity is named, and no longer once its distro disconnects (#979)', async (t) => {
  const { sampler, worker, far, tick } = rig(t);
  sampler.start();
  await settled();
  worker.answer(HIGH);
  worker.answerTable(table('P1', 300));
  await settled();
  assert.deepEqual(sampler.snapshot().notRunning, { at: NOW, activities: [{ activityId: 'here', ram: 300 }, { activityId: 'far', ram: 200 }] });
  far.reading = undefined;
  tick();
  worker.answer(HIGH);
  await settled();
  assert.deepEqual(sampler.snapshot().notRunning?.activities, [{ activityId: 'here', ram: 300 }]);
  assert.equal(worker.tables.length, 1);
});

test('a distro\'s failed read alone is not tried again under high pressure; the host\'s is (#979)', async (t) => {
  const { sampler, worker, far, tick } = rig(t);
  far.tableFails = true;
  sampler.start();
  await settled();
  worker.answer(HIGH);
  worker.answerTable(); // the host's failed
  await settled();
  tick();
  worker.answer(HIGH);
  worker.answerTable({ ...table('P1', 300), at: NOW + EVERY });
  await settled();
  tick();
  worker.answer(HIGH);
  await settled();
  assert.deepEqual([worker.tables.length, far.asked.filter((ids) => ids !== undefined).length], [2, 2]);
  assert.deepEqual(sampler.snapshot().notRunning?.activities, [{ activityId: 'here', ram: 300 }]);
});

test('with no way to start a thread no distro is asked either (#979)', async (t) => {
  const { sampler, far, tick } = rig(t, false);
  sampler.start();
  tick();
  assert.deepEqual([await sampler.processes(), sampler.snapshot().distros, far.asked], [{ activities: [], orphans: NO_ORPHANS }, undefined, []]);
});
