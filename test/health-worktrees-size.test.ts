import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { WorktreesSize } from '../src/health/types.js';
import { createWorktreesSize, type WorktreesSizer } from '../src/health/worktrees-size.js';
import { type Machine, MachineError, type MachineFs, type RunProcess, type RunResult } from '../src/machine.js';
import type { Workspace } from '../src/types.js';
import type { VersionedMachine } from '../src/wsl/distro-status.js';
import { fakeMachine, fakeWsl, HOST_PATHS } from './fake-machine.js';
import { fakeLog } from './fakes.js';
import { asSizeWorker, FakeSizeWorker } from './health-fake-worker.js';

const NOW = 1_800_000_000_000;
const INTERVAL = 600_000;
const DISTRO_FOLDER = '/home/u/site/.hive/worktrees';
type Place = Pick<Workspace, 'name' | 'path' | 'machine'>;
const local = (name: string): Place => ({ name, path: `/${name}`, machine: 'local' });
const SITE: Place = { name: 'site', path: '/home/u/site', machine: 'wsl:Debian' };

interface Rig { sizes: WorktreesSizer; workers: FakeSizeWorker[]; lines: string[]; clock: { at: number }; refuse: { next: boolean } }
function rig(t: TestContext, places: readonly Place[], { distro, limitMs }: { distro?: Machine; limitMs?: number } = {}): Rig {
  const workers: FakeSizeWorker[] = [];
  const { log, lines } = fakeLog();
  const clock = { at: NOW };
  const refuse = { next: false };
  const host = fakeMachine();
  const sizes = createWorktreesSize({
    workspaces: () => places, log, now: () => clock.at, limitMs,
    machineFor: ({ machine }) => (machine === 'local' || distro === undefined ? host : distro),
    startWorker: (folder) => {
      if (refuse.next) {
        refuse.next = false;
        throw new Error('no thread');
      }
      const fake = new FakeSizeWorker(folder);
      workers.push(fake);
      return asSizeWorker(fake);
    },
  });
  t.after(() => sizes.stop());
  return { sizes, workers, lines, clock, refuse };
}

// Polls: what a measure waits for is another turn of the loop, never the clock
async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  for (let turn = 0; turn < 400; turn += 1) {
    const value = read();
    if (value !== undefined) return value;
    await sleep(5);
  }
  return assert.fail(`never: ${what}`);
}
const worker = (r: Rig, at: number): Promise<FakeSizeWorker> => until(() => r.workers[at], `thread ${at}`);
const measured = (r: Rig, at = NOW): Promise<WorktreesSize> => until(() => {
  const answer = r.sizes.read();
  return answer.measuredAt === at ? answer : undefined;
}, 'the end of the measure');

test('only a request starts a measure, one at a time, and the answer has no size until it ends (#982)', async (t) => {
  const r = rig(t, [local('a')]);
  await sleep(20);
  assert.equal(r.workers.length, 0, 'nobody asked');
  assert.deepEqual(r.sizes.read(), { unread: [], notRunning: [] });
  assert.deepEqual(r.sizes.read(), { unread: [], notRunning: [] });
  const first = await worker(r, 0);
  assert.deepEqual([r.workers.length, first.folder], [1, HOST_PATHS.join('/a', '.hive', 'worktrees')]);
  assert.equal(first.listenersAtUnref, 3, 'unref comes after the listeners, or the message one holds the process');
  first.read({ size: 700 });
  assert.deepEqual(await measured(r), { size: 700, measuredAt: NOW, unread: [], notRunning: [] });
});

test('the next measure waits 10 minutes from the end of the last, and the old answer serves until it ends (#982)', async (t) => {
  const r = rig(t, [local('a')]);
  r.sizes.read();
  (await worker(r, 0)).read({ size: 700 });
  await measured(r);
  r.clock.at = NOW + INTERVAL - 1;
  r.sizes.read();
  await sleep(20);
  assert.equal(r.workers.length, 1);
  r.clock.at = NOW + INTERVAL;
  assert.equal(r.sizes.read().size, 700);
  const second = await worker(r, 1);
  assert.equal(r.sizes.read().size, 700);
  second.read({ size: 900 });
  assert.equal((await measured(r, NOW + INTERVAL)).size, 900);
});

test('local folders are walked one after the other and summed (#982)', async (t) => {
  const r = rig(t, [local('a'), local('b')]);
  r.sizes.read();
  const first = await worker(r, 0);
  await sleep(20);
  assert.equal(r.workers.length, 1, 'the second waits');
  first.read({ size: 1 });
  (await worker(r, 1)).read({ size: 2 });
  assert.equal((await measured(r)).size, 3);
});

const FAILURES: [string, string, (fake: FakeSizeWorker) => void][] = [
  ['a code', 'EACCES', (fake) => fake.read({ code: 'EACCES' })],
  ['an error', 'unknown', (fake) => fake.fail('cannot read /a/.hive/worktrees')],
  ['an exit with no reading', 'no_answer', (fake) => fake.leave(1)],
  ['the limit', 'timeout', () => undefined],
];
for (const [what, code, happen] of FAILURES) {
  test(`${what} leaves its workspace out, named, and keeps the other's size (#982)`, async (t) => {
    const r = rig(t, [local('a'), local('b')], what === 'the limit' ? { limitMs: 1_000 } : {});
    r.sizes.read();
    const first = await worker(r, 0);
    happen(first);
    (await worker(r, 1)).read({ size: 2 });
    assert.deepEqual(await measured(r), { size: 2, measuredAt: NOW, unread: ['a'], notRunning: [] });
    assert.deepEqual(r.lines, [`WARN health: the worktrees of a could not be measured: ${code}`], 'the name and the code, never the path');
    assert.equal(first.ended, what === 'the limit', 'only a walk that goes on is stopped');
  });
}

test('a thread that does not start leaves its workspace out and keeps the other\'s size (#982)', async (t) => {
  const r = rig(t, [local('a'), local('b')]);
  r.refuse.next = true;
  r.sizes.read();
  (await worker(r, 0)).read({ size: 2 }); // b's: a's never started
  assert.deepEqual(await measured(r), { size: 2, measuredAt: NOW, unread: ['a'], notRunning: [] });
  assert.deepEqual(r.lines, ['WARN health: the worktrees of a could not be measured: unknown']);
});

test('with no folder read there is no size, but the measure has its time (#982)', async (t) => {
  const r = rig(t, [local('a')]);
  r.sizes.read();
  (await worker(r, 0)).read({ code: 'EACCES' });
  assert.deepEqual(await measured(r), { size: undefined, measuredAt: NOW, unread: ['a'], notRunning: [] });
});

test('with no workspace nothing is measured, so the first one saved does not wait 10 minutes (#982)', async (t) => {
  const places: Place[] = [];
  const r = rig(t, places);
  assert.deepEqual(r.sizes.read(), { unread: [], notRunning: [] });
  await sleep(20);
  places.push(local('a'));
  r.sizes.read();
  (await worker(r, 0)).read({ size: 5 });
  assert.equal((await measured(r)).size, 5);
});

test('stop() ends the thread, drops the measure without a log line, and a later request starts none (#982)', async (t) => {
  const r = rig(t, [local('a'), local('b')]);
  r.sizes.read();
  const first = await worker(r, 0);
  r.sizes.stop();
  r.sizes.stop();
  assert.equal(first.ended, true);
  await sleep(20);
  assert.deepEqual(r.sizes.read(), { unread: [], notRunning: [] });
  await sleep(20);
  assert.deepEqual([r.workers.length, r.lines], [1, []]);
});

// A distro's machine that records what is asked of it
interface Distro { machine: VersionedMachine; listed: string[]; runs: RunProcess[] }
const done = (code: number | string, stdout: string): RunResult => ({ code, stdout: Buffer.from(stdout), stderr: '', tail: '' });
function distroOf({ isConnected = () => true, readdir = async () => [], run = async () => done(0, `12\t${DISTRO_FOLDER}\n`) }: {
  isConnected?: () => boolean; readdir?: () => Promise<string[]>; run?: () => Promise<RunResult>;
} = {}): Distro {
  const listed: string[] = [];
  const runs: RunProcess[] = [];
  const list = async (path: string): Promise<string[]> => { listed.push(path); return readdir(); };
  const base = fakeWsl('Debian', { fs: { readdir: list as MachineFs['readdir'] }, run: async (p) => { runs.push(p); return run(); } });
  return { machine: { ...base, info: () => assert.fail('info() would start the helper'), isConnected }, listed, runs };
}

test('a distro that is not connected is named apart, and its machine gets no call (#982)', async (t) => {
  const distro = distroOf({ isConnected: () => false });
  const r = rig(t, [SITE], { distro: distro.machine });
  r.sizes.read();
  assert.deepEqual(await measured(r), { size: undefined, measuredAt: NOW, unread: [], notRunning: ['site'] });
  assert.deepEqual([distro.listed, distro.runs, r.lines], [[], [], []]);
});

test('a machine that cannot say whether it is connected counts as one that is not (#982)', async (t) => {
  const r = rig(t, [SITE], { distro: fakeWsl('Debian', { run: () => assert.fail('no call') }) });
  r.sizes.read();
  assert.deepEqual((await measured(r)).notRunning, ['site']);
});

test('a connected distro is listed once and measured with one du, beside the local folders (#982)', async (t) => {
  const distro = distroOf();
  const r = rig(t, [local('a'), SITE], { distro: distro.machine });
  r.sizes.read();
  (await worker(r, 0)).read({ size: 1 });
  assert.deepEqual(await measured(r), { size: 1 + 12 * 1024, measuredAt: NOW, unread: [], notRunning: [] });
  assert.deepEqual(distro.listed, [DISTRO_FOLDER]);
  const [{ command, args, cwd, env, timeoutMs }] = distro.runs as [RunProcess];
  assert.deepEqual([distro.runs.length, command, args, cwd, env], [1, 'du', ['-skH', DISTRO_FOLDER], '/', { LC_ALL: 'C' }]);
  assert.ok(timeoutMs !== undefined && timeoutMs > 0 && timeoutMs <= 300_000, String(timeoutMs));
});

test('a distro that stops between the two calls gets no du: it would start it again (#982)', async (t) => {
  const answers = [true, false];
  const distro = distroOf({ isConnected: () => answers.shift() ?? false });
  const r = rig(t, [SITE], { distro: distro.machine });
  r.sizes.read();
  assert.deepEqual((await measured(r)).notRunning, ['site']);
  assert.equal(distro.runs.length, 0);
});

const gone = (code: string): MachineError => new MachineError(`${code}: ${DISTRO_FOLDER}`, { code });
const OUTCOMES: [string, Parameters<typeof distroOf>[0], Partial<WorktreesSize>, string[]][] = [
  ['du that exits 1 with a total counts: a file went away under it', { run: async () => done(1, `12\t${DISTRO_FOLDER}\n`) }, { size: 12 * 1024, unread: [] }, []],
  ['du with no total is unread', { run: async () => done(1, '') }, { size: undefined, unread: ['site'] }, ['1']],
  ['a run that rejects is unread', { run: async () => { throw gone(MachineError.UNAVAILABLE); } }, { size: undefined, unread: ['site'] }, [MachineError.UNAVAILABLE]],
  ['a folder that cannot be listed is unread', { readdir: async () => { throw gone('EACCES'); } }, { size: undefined, unread: ['site'] }, ['EACCES']],
  ['a folder that is not there is 0', { readdir: async () => { throw gone('ENOENT'); }, run: async () => assert.fail('no du') }, { size: 0, unread: [] }, []],
  ['a distro that never answers is unread at the limit', { readdir: () => new Promise(() => undefined) }, { size: undefined, unread: ['site'] }, ['timeout']],
];
for (const [what, parts, expected, codes] of OUTCOMES) {
  test(`${what} (#982)`, async (t) => {
    const r = rig(t, [SITE], { distro: distroOf(parts).machine, limitMs: 200 });
    r.sizes.read();
    const { size, unread } = await measured(r);
    assert.deepEqual({ size, unread }, expected);
    assert.deepEqual(r.lines, codes.map((code) => `WARN health: the worktrees of site could not be measured: ${code}`));
  });
}
