// A distro's health on a real kernel (#979), WSL 1 and WSL 2: what its own /proc says, through the machine's open link.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { cpus } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { ptyOf } from '../../src/health/attribution.js';
import { createDistros, type Distros } from '../../src/health/distro.js';
import { readWin32Processes } from '../../src/health/processes-win32.js';
import { processIo } from '../../src/health/read-processes.js';
import type { PtyRecord } from '../../src/health/pty-records.js';
import type { OrphanEntry, ProcessEntry } from '../../src/health/types.js';
import type { Machine, RunSpec } from '../../src/machine.js';
import { isRunning, openPty, realWsl, shellSpec, stdoutOf, within } from './real-wsl.js';
import { NO_ORPHANS, noRecords } from '../health-process-io.js';

const WAIT_MS = 30_000;
const CLOCK_MS = 10_000; // what a start may be off by: the pty's own launch and the two clocks
const BETWEEN_MS = 4_000; // past the 3 s a table serves
const TABLE_IDLE_MS = 10_000;

const distrosOf = (t: TestContext, machine: Machine, ptyId = 'wsl979none', ended?: PtyRecord[]): Distros => createDistros({
  machines: () => [machine], options: () => ({ linuxStallLimit: 10 }), cores: () => cpus().length, log: { warn: (line) => t.diagnostic(line) }, now: Date.now,
  records: noRecords({ ended: () => ended ?? [] }),
  owners: () => ({ ptys: ended === undefined ? [{ id: ptyId, machine: machine.id, activityId: 'a', role: 'command', isLive: true }] : [], running: new Set(), worktrees: new Set() }),
});
const command = (ptyId: string, cwd: string, line: string): RunSpec => ({ ...shellSpec(ptyId, cwd, ''), run: { command: line, env: {}, endTree: true } });

test('a distro with no helper is asked nothing and stays as it was (#979)', async (t) => {
  const { machine } = realWsl(t);
  const distros = distrosOf(t, machine);
  await distros.sample();
  assert.deepEqual([distros.health(), await distros.read(), machine.isConnected()], [undefined, [{ activities: [], orphans: NO_ORPHANS }], false]);
});

test('the distro\'s memory is read on both, and its pressure where the kernel has PSI, which WSL 1\'s has not (#979)', async (t) => {
  const { machine } = realWsl(t);
  await machine.exec('true', []); // the helper is up
  const distros = distrosOf(t, machine);
  await distros.sample();
  const [entry] = distros.health() ?? [];
  const hasPsi = await machine.exec('cat', ['/proc/pressure/memory']).then(() => true, () => false);
  assert.ok(entry?.memory !== undefined && entry.memory.used > 0 && entry.memory.used < entry.memory.total, JSON.stringify(entry));
  assert.equal(entry.pressure !== undefined, hasPsi);
  if (machine.wslVersion() === 1) assert.equal(hasPsi, false);
});

test('a run\'s processes come with the distro\'s pids, starts, ram and then cpu, one whose parent ended included, and without the wrapper (#979)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const ptyId = 'wsl979tree';
  const marker = `sleep ${randomInt(800_000, 900_000)}`;
  const cwd = await freshDir();
  const before = Date.now();
  // the subshell ends at once, so the sleep has lost its parent; the loop keeps the command's own shell on the cpu
  await openPty(t, machine, command(ptyId, cwd, `(nohup ${marker} >/dev/null 2>&1 &); while :; do :; done`));
  const distros = distrosOf(t, machine, ptyId);
  let rows: ProcessEntry[] = [];
  const read = async (): Promise<void> => { rows = (await distros.read())[0]?.activities[0]?.processes ?? []; };
  await within(WAIT_MS, async () => {
    await read();
    return rows.some(({ name }) => name === 'sleep');
  }, 'the detached sleep in the table', () => JSON.stringify(rows));
  assert.deepEqual(rows.map(({ isChild }) => isChild), [false, true], JSON.stringify(rows));
  const [lead, orphan] = rows;
  assert.ok(lead !== undefined && orphan !== undefined);
  assert.equal((await stdoutOf(machine, 'pgrep', ['-f', '--', `^${marker}`])).trim(), String(orphan.pid));
  assert.ok((await stdoutOf(machine, 'cat', [`/proc/${lead.pid}/environ`])).includes(`HIVE_PTY_ID=${ptyId}`));
  for (const { ram, startedAt } of rows) {
    assert.ok(ram > 0, `ram: ${JSON.stringify(rows)}`);
    assert.ok(startedAt > before - CLOCK_MS && startedAt < Date.now() + CLOCK_MS, `start: ${JSON.stringify({ before, rows })}`);
  }
  await sleep(BETWEEN_MS);
  await read();
  assert.ok((rows.find(({ pid }) => pid === lead.pid)?.cpu ?? 0) > 0, `cpu: ${JSON.stringify(rows)}`);
});

test('a run\'s node is listed with the port it listens on, as the distro has it, on WSL 2; on WSL 1 with none (#980)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const ptyId = 'wsl980port';
  const line = `node -e "require('node:net').createServer().listen(0, '127.0.0.1', function () { console.log('port=' + this.address().port); })"`;
  const run = await openPty(t, machine, command(ptyId, await freshDir(), line));
  const portIn = (): number => Number(/port=(\d+)/.exec(run.output())?.[1] ?? 0);
  await within(WAIT_MS, async () => portIn() > 0, 'the server\'s port', run.output);
  const distros = distrosOf(t, machine, ptyId);
  let node: ProcessEntry | undefined;
  await within(WAIT_MS, async () => {
    node = (await distros.read())[0]?.activities[0]?.processes.find(({ name }) => name === 'node');
    return node !== undefined;
  }, 'the node in the table');
  assert.deepEqual(node?.ports, machine.wslVersion() === 1 ? undefined : [portIn()]);
});

test('on WSL 1 no process of the distro descends from the Hive\'s in Windows\' own table, so none is counted twice (#979)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const cwd = await freshDir();
  if (machine.wslVersion() !== 1) return t.skip('only WSL 1 shows a distro\'s processes to Windows');
  const marker = `sleep ${randomInt(900_000, 999_000)}`;
  await openPty(t, machine, command('wsl979twice', cwd, `${marker}; :`));
  await within(WAIT_MS, () => isRunning(machine, `^${marker}`), 'the marked sleep inside the distro');
  const raw = await readWin32Processes({ ...processIo(TABLE_IDLE_MS), msysTags: async () => '' }, new Set()); // no sh.exe of Git's among the children
  assert.ok(raw.some(({ name }) => name === 'sleep'), 'the distro\'s sleep is in Windows\' table');
  const ours = ptyOf(raw, [{ id: 'hive', root: process.pid }]);
  const counted = raw.filter(({ pid, name }) => ours.has(pid) && ['init', 'sh', 'bash', 'sleep'].includes(name));
  assert.deepEqual(counted.map(({ pid, ppid, name }) => [pid, ppid, name]), []);
});

test('what an ended session left is listed with its boot id, and ended by the helper (#981)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const ptyId = 'wsl981left';
  const marker = `sleep ${randomInt(700_000, 799_000)}`;
  const startedAt = Date.now();
  // setsid: the pty's hangup and its group end without it
  const run = await openPty(t, machine, shellSpec(ptyId, await freshDir(), `(setsid nohup ${marker} >/dev/null 2>&1 &); sleep 1`));
  await within(WAIT_MS, async () => run.code() !== undefined, 'the session\'s end', run.output);
  const distros = distrosOf(t, machine, ptyId, [{ id: ptyId, machine: machine.id, startedAt, exitedAt: Date.now(), role: 'command' }]);
  let left: OrphanEntry[] = [];
  await within(WAIT_MS, async () => {
    left = (await distros.read())[0]?.orphans.processes ?? [];
    return left.some(({ name }) => name === 'sleep');
  }, 'the sleep without an activity', () => JSON.stringify(left));
  const entry = left.find(({ name }) => name === 'sleep') ?? assert.fail('not listed');
  const bootId = (await stdoutOf(machine, 'cat', ['/proc/sys/kernel/random/boot_id'])).trim();
  assert.deepEqual([entry.machine, entry.bootId, entry.isProven, entry.why, entry.role], [machine.id, bootId, true, 'ended', 'command']);
  const { pid, startKey } = entry;
  assert.equal(await distros.end(machine.id, { pid, startKey: '1', ptyId, bootId }), 'gone');
  assert.equal(await isRunning(machine, `^${marker}`), true);
  assert.equal(await distros.end(machine.id, { pid, startKey, ptyId, bootId }), 'ended');
  await within(WAIT_MS, async () => !(await isRunning(machine, `^${marker}`)), 'the sleep\'s end');
});
