import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { createProcessTables } from '../src/health/processes.js';
import type { Asked, EndedPty, EndOutcome, EndTarget, HealthAnswer, HealthQuestion, MachineReading, ProcessRow, ProcessTable, PtyRef } from '../src/health/types.js';
import { posixShell } from '../src/posix-shell.js';
import type { Exec } from '../src/types.js';
import { listProcesses } from '../src/win-procs.js';
import { NO_ENVIRON, ONLY_WIN32, ONLY_WIN32_X64 } from './posix-only.js';
import { NO_PROCESS_LIST } from './process-list.js';
import { gone, isAlive } from './process-probe.js';
import { tempDir } from './temp-dir.js';

const WAIT_MS = 20_000;
const POLL_MS = 100;
const IDLE = 'setInterval(() => {}, 1000);\n';
const hasPsi = (): Promise<boolean> => readFile('/proc/pressure/memory', 'utf8').then(() => true, () => false);

async function startWorker(t: TestContext, tableIdleMs?: number): Promise<Worker> {
  const worker = new Worker(new URL('../src/health/worker.js', import.meta.url), { workerData: { home: await tempDir(t, 'health-'), tableIdleMs } });
  t.after(async () => { await worker.terminate(); });
  return worker;
}

async function ask(worker: Worker, question: HealthQuestion): Promise<HealthAnswer> {
  const answer = once(worker, 'message'); // it rejects when the worker emits an error
  worker.postMessage(question);
  return ((await answer) as [HealthAnswer])[0];
}

async function readingOf(worker: Worker): Promise<MachineReading> {
  const answer = await ask(worker, { kind: 'machine' });
  return answer.kind === 'machine' ? answer.reading : assert.fail('not a reading');
}

async function tableOf(worker: Worker, ptys: PtyRef[], ended: EndedPty[] = []): Promise<ProcessTable> {
  const answer = await ask(worker, { kind: 'processes', ptys, ended });
  return (answer.kind === 'processes' ? answer.table : undefined) ?? assert.fail('no table');
}

// The process may not be up yet when the first table is taken
async function rowFor(worker: Worker, pty: PtyRef, isIt: (row: ProcessRow) => boolean): Promise<ProcessRow> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const table = await tableOf(worker, [pty]);
    const row = table.rows.find(isIt);
    if (row !== undefined) return row;
    if (Date.now() > deadline) assert.fail(`not listed: ${JSON.stringify(table.rows)}`);
    await sleep(POLL_MS);
  }
}

async function pidIn(t: TestContext, path: string): Promise<number> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const pid = Number(/^(\d+);/.exec(await readFile(path, 'utf8').catch(() => ''))?.[1]);
    if (pid > 0) {
      t.after(() => { if (isAlive(pid)) process.kill(pid, 'SIGKILL'); });
      return pid;
    }
    if (Date.now() > deadline) assert.fail(`no pid in ${path}`);
    await sleep(POLL_MS);
  }
}

test('the real worker reads this lane\'s own machine, once per message (#975)', async (t) => {
  const worker = await startWorker(t);
  const first = await readingOf(worker);
  assert.ok((first.cores ?? 0) > 0, 'cores');
  assert.ok((first.rss ?? 0) > 0, 'rss');
  assert.ok((first.diskFree ?? 0) > 0, 'free disk');
  assert.ok(first.memory !== undefined && first.memory.used > 0 && first.memory.used < first.memory.total, `memory: ${JSON.stringify(first.memory)}`);
  assert.ok(first.swap !== undefined && first.swap.used <= first.swap.total, `swap: ${JSON.stringify(first.swap)}`);
  assert.equal(first.stalled !== undefined, await hasPsi(), 'the stall figure, where the kernel has PSI');
  const second = await readingOf(worker);
  assert.ok((second.cpuTicks?.total ?? 0) >= (first.cpuTicks?.total ?? Number.POSITIVE_INFINITY), 'the ticks count since boot');
});

// NO_PROCESS_LIST asks pgrep, which Windows never has: there the table comes from the PowerShell
test('the real worker finds a child by its HIVE_PTY_ID, or under its root on Windows, and lets nothing else of its environment out (#978)', { skip: process.platform !== 'win32' && NO_PROCESS_LIST, timeout: 60_000 }, async (t) => {
  const worker = await startWorker(t);
  const script = join(await tempDir(t, 'health-'), 'probe-script.cjs');
  await writeFile(script, IDLE);
  const before = Date.now();
  const child = spawn(process.execPath, [script, 'probe-secret'], { stdio: 'ignore', env: { ...process.env, HIVE_PTY_ID: 'health-test', PROBE_TOKEN: 'probe-secret' } });
  t.after(() => { child.kill(); });
  const pty = { id: 'health-test', ...(process.platform === 'win32' ? { root: child.pid } : {}) };
  const row = await rowFor(worker, pty, ({ pid }) => pid === child.pid);
  assert.deepEqual([row.name, row.ptyId], ['node', 'health-test']);
  assert.ok(row.ram > 0 && Math.abs(row.startedAt - before) < 5000, JSON.stringify(row));
  const table = await tableOf(worker, [pty]);
  assert.ok(table.ram >= process.memoryUsage.rss() / 2, 'the total holds the daemon, here this process');
  assert.ok(!JSON.stringify(table).includes('probe-secret'));
});

// netstat on macOS and Windows, /proc on Linux: this lane's own
test('the real worker lists the port a child listens on, and none for a process that listens on nothing (#980)', { skip: process.platform !== 'win32' && NO_PROCESS_LIST, timeout: 60_000 }, async (t) => {
  const worker = await startWorker(t);
  const script = join(await tempDir(t, 'health-'), 'listen.cjs');
  await writeFile(script, "const server = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(server.address().port); });\n");
  const start = (args: string[], id: string): ChildProcess => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HIVE_PTY_ID: id } });
    t.after(() => { child.kill(); });
    return child;
  };
  const ptyOf = (child: ChildProcess, id: string): PtyRef => ({ id, ...(process.platform === 'win32' ? { root: child.pid } : {}) });
  const quiet = start(['-e', IDLE], 'health-quiet');
  const server = start([script], 'health-ports');
  const [printed] = (await once(server.stdout ?? assert.fail('no stdout'), 'data')) as [Buffer];
  const port = Number(printed.toString());
  const ptys = [ptyOf(server, 'health-ports'), ptyOf(quiet, 'health-quiet')];
  const deadline = Date.now() + WAIT_MS; // the ports are kept 10 s: a child not yet up at the first read has to wait for the next
  for (;;) {
    const { rows } = await tableOf(worker, ptys);
    const listening = rows.find(({ pid }) => pid === server.pid);
    const silent = rows.find(({ pid }) => pid === quiet.pid);
    if (listening?.ports !== undefined && silent !== undefined) {
      assert.deepEqual([listening.ports, silent.ports], [[port], undefined]);
      return;
    }
    if (Date.now() > deadline) assert.fail(`port ${port} not listed: ${JSON.stringify(rows)}`);
    await sleep(POLL_MS);
  }
});

test('a detached child whose parent died is still its pty\'s (#978)', { skip: NO_PROCESS_LIST || NO_ENVIRON, timeout: 60_000 }, async (t) => {
  const worker = await startWorker(t);
  const dir = await tempDir(t, 'health-');
  await writeFile(join(dir, 'orphan.cjs'), `require('node:fs').writeFileSync(process.argv[2], process.pid + ';'); ${IDLE}`);
  const parent = spawn(process.execPath, ['-e', "require('node:child_process').spawn(process.execPath, ['orphan.cjs', 'orphan.pid'], { detached: true, stdio: 'ignore' }).unref()"], {
    cwd: dir, stdio: 'ignore', env: { ...process.env, HIVE_PTY_ID: 'health-orphan' },
  });
  await once(parent, 'exit');
  const orphan = await pidIn(t, join(dir, 'orphan.pid'));
  const row = await rowFor(worker, { id: 'health-orphan' }, ({ pid }) => pid === orphan);
  assert.notEqual(row.ppid, parent.pid);
});

// through a script, as an npm shim, and started by the line itself, as an agent
for (const how of ['script', 'direct'] as const) {
  test(`on the Windows lane a node is its pty's own process, past the shells that start it: ${how} (#978)`, { skip: ONLY_WIN32, timeout: 60_000 }, async (t) => {
    const worker = await startWorker(t);
    const dir = await tempDir(t, 'health-');
    const run = `"${process.execPath.replaceAll('\\', '/')}" child.cjs child.pid`; // sh.exe reads a doubled backslash as one
    await writeFile(join(dir, 'child.cjs'), `require('node:fs').writeFileSync(process.argv[2], process.pid + ';'); ${IDLE}`);
    await writeFile(join(dir, 'shim'), `#!/bin/sh\nexec ${run}\n`);
    const line = { script: './shim; exit 0', direct: `${run}; exit 0` }[how];
    const shell = spawn(posixShell().shell, ['-c', line], { cwd: dir, stdio: 'ignore', windowsHide: true, env: { ...process.env, HIVE_PTY_ID: 'health-shim' } });
    t.after(() => { shell.kill(); });
    const child = await pidIn(t, join(dir, 'child.pid'));
    const row = await rowFor(worker, { id: 'health-shim', root: shell.pid }, ({ pid }) => pid === child);
    assert.equal(row.name, 'node');
    const owner = { id: 'health-shim', machine: 'local', root: shell.pid, activityId: 'a', role: 'command', isLive: true } as const;
    // A hidden spawn gets a console of its own, whose conhost.exe is the shell's child; a pty's console host is the daemon's
    const withoutConsole = async ({ ptys }: Asked): Promise<ProcessTable> => {
      const table = await tableOf(worker, ptys);
      return { ...table, rows: table.rows.filter(({ name }) => name !== 'conhost') };
    };
    const tables = createProcessTables({ ask: withoutConsole, owners: () => ({ ptys: [owner], running: new Set(), worktrees: new Set() }), platform: 'win32', records: () => [], now: Date.now });
    const { activities } = await tables.read();
    assert.deepEqual(activities[0]?.processes.map(({ pid, isChild }) => [pid, isChild]), [[child, false]], JSON.stringify(activities));
    process.kill(child); // win32 keeps a running process's cwd from being removed
    assert.equal(await gone(child), true);
  });
}

test('on the Windows lane the PowerShell of a terminated worker ends by its own limit (#978)', { skip: ONLY_WIN32, timeout: 90_000 }, async (t) => {
  const worker = await startWorker(t, 10_000);
  await tableOf(worker, []);
  const rows = await listProcesses(promisify(execFile) as Exec);
  // the listing's own PowerShell is a child too: only the resident one runs without -InputFormat
  const resident = rows.find(({ ppid, line }) => ppid === process.pid && /powershell/i.test(line) && !line.includes('-InputFormat'));
  assert.ok(resident !== undefined, 'the resident PowerShell is up');
  await worker.terminate();
  assert.equal(await gone(resident.pid, 30_000), true);
});

test('on Windows the worker reads the pressure, and so does the one that replaces it (#977)', { skip: ONLY_WIN32_X64 }, async (t) => {
  for (const which of ['first', 'second']) {
    const worker = await startWorker(t);
    const { pressure, swap } = await readingOf(worker);
    assert.ok(pressure === 'normal' || pressure === 'high', `${which} worker's pressure: ${pressure}`);
    assert.ok(swap !== undefined, `${which} worker's swap`);
    await worker.terminate();
  }
});

async function endOf(worker: Worker, target: EndTarget): Promise<EndOutcome> {
  const answer = await ask(worker, { kind: 'end', target, ptys: [], ended: [{ id: target.ptyId }] });
  return answer.kind === 'end' ? answer.outcome : assert.fail('not an end');
}

for (const [how, first] of [['leaves when asked', ''], ['ignores the SIGTERM', "process.on('SIGTERM', () => {}); "]] as const) {
  test(`what an ended pty left is listed and ended by the real worker, one that ${how} (#981)`, { skip: NO_PROCESS_LIST || NO_ENVIRON, timeout: 60_000 }, async (t) => {
    const worker = await startWorker(t);
    const dir = await tempDir(t, 'health-');
    await writeFile(join(dir, 'left.cjs'), `${first}require('node:fs').writeFileSync(process.argv[2], process.pid + ';'); ${IDLE}`);
    const parent = spawn(process.execPath, ['-e', "require('node:child_process').spawn(process.execPath, ['left.cjs', 'left.pid'], { detached: true, stdio: 'ignore' }).unref()"], {
      cwd: dir, stdio: 'ignore', env: { ...process.env, HIVE_PTY_ID: 'health-left' },
    });
    await once(parent, 'exit');
    const pid = await pidIn(t, join(dir, 'left.pid'));
    const row = (await tableOf(worker, [], [{ id: 'health-left' }])).rows.find((at) => at.pid === pid) ?? assert.fail('not listed');
    assert.deepEqual([row.ptyId, row.tag], ['health-left', 'health-left']);
    const target = { pid, startKey: row.startKey, ptyId: 'health-left' };
    assert.equal(await endOf(worker, { ...target, startKey: 'another' }), 'gone');
    assert.equal(isAlive(pid), true, 'another start is another process');
    assert.equal(await endOf(worker, target), 'ended');
    assert.equal(await gone(pid), true);
    assert.equal(await endOf(worker, target), 'gone');
  });
}

test('an end asked during a table waits for it, and both are answered (#981)', { skip: process.platform !== 'win32' && NO_PROCESS_LIST, timeout: 60_000 }, async (t) => {
  const worker = await startWorker(t);
  const answers: HealthAnswer[] = [];
  const both = new Promise<void>((resolve) => { worker.on('message', (answer: HealthAnswer) => { if (answers.push(answer) === 2) resolve(); }); });
  worker.postMessage({ kind: 'processes', ptys: [], ended: [] } satisfies HealthQuestion);
  worker.postMessage({ kind: 'end', target: { pid: 2, startKey: 'none', ptyId: 'none' }, ptys: [], ended: [] } satisfies HealthQuestion);
  await both;
  const [table, end] = answers;
  assert.ok(table.kind === 'processes' && table.table !== undefined, JSON.stringify(table));
  assert.deepEqual(end, { kind: 'end', outcome: 'gone' });
});
