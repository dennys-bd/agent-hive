import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { readWin32Processes, residentTable, startTablePowerShell, type TableChild, TAGS_SCRIPT, tableScript } from '../src/health/processes-win32.js';
import { fakeProcessIo } from './health-process-io.js';
import { ONLY_WIN32 } from './posix-only.js';
import { gone } from './process-probe.js';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const row = (pid: number, ppid: number, name: string, line: string, date = '20270101130641.500000-180'): string =>
  `${pid}|${ppid}|${date}|20000|30000|4096|${b64(name)}|${line === '' ? '' : b64(line)}`;
const TABLE = [
  row(0, 0, 'System Idle Process', '', ''), row(4, 0, 'System', ''), row(20, 4, 'sh.exe', '"C:\\Program Files\\Git\\usr\\bin\\sh.exe" -c x'),
  row(30, 20, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" C:\\w\\node_modules\\vitest\\vitest.mjs --token probe-secret'), 'garbage', 'end', '',
].join('\r\n');
const TAGS = '/proc/701/environ:HIVE_PTY_ID=P1\0/proc/702/environ:HIVE_PTY_ID=other\0/proc/701/winpid:20\n/proc/702/winpid:30\n';

test('Windows: a row per process with its start in UTC, its cpu from 100 ns units, its name without .exe, its script and its tag (#978)', async () => {
  const rows = await readWin32Processes(fakeProcessIo({ winTable: async () => TABLE, msysTags: async () => TAGS }), new Set(['P1']));
  const at = { startKey: '20270101130641.500000-180', startedAt: Date.UTC(2027, 0, 1, 16, 6, 41, 500), cpuMs: 5, ram: 4096 };
  assert.deepEqual(rows, [
    { pid: 4, ppid: 0, ...at, name: 'System', script: undefined, tag: undefined },
    { pid: 20, ppid: 4, ...at, name: 'sh', script: undefined, tag: 'P1' },
    { pid: 30, ppid: 20, ...at, name: 'node', script: 'vitest', tag: undefined },
  ]);
  assert.ok(!JSON.stringify(rows).includes('probe-secret'));
});

test('Windows: no tags still gives the table, no table rejects (#978)', async () => {
  const rows = await readWin32Processes(fakeProcessIo({ winTable: async () => TABLE }), new Set(['P1']));
  assert.deepEqual(rows.map(({ tag }) => tag), [undefined, undefined, undefined]);
  await assert.rejects(readWin32Processes(fakeProcessIo({ msysTags: async () => TAGS }), new Set(['P1'])));
});

test('the scripts name no cmdlet and no id, and the shell\'s has no backslash, which sh.exe would collapse (#970, #978)', () => {
  assert.doesNotMatch(tableScript(30_000).join('\n'), /\b[A-Z][A-Za-z]+-[A-Z][A-Za-z]+\b/);
  assert.ok(!TAGS_SCRIPT.includes('\\'));
});

// A stand-in for the PowerShell, on every OS: one reply per line, as `mode` says
function standIn(mode: 'whole' | 'silent' | 'cut'): () => TableChild {
  const reply = { whole: "console.log('1|x'); console.log('end')", silent: '', cut: "process.stdout.write('1|x\\nen', () => process.exit(0))" }[mode];
  const code = `require('node:readline').createInterface({ input: process.stdin }).on('line', () => { ${reply} })`;
  return () => spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
}

test('one child answers table after table, and a new one starts once it ended (#978)', async (t) => {
  const children: TableChild[] = [];
  const start = standIn('whole');
  const ask = residentTable(() => {
    const child = start();
    children.push(child);
    return child;
  });
  t.after(() => { for (const child of children) child.kill(); });
  assert.match(await ask(), /^1\|x\r?\nend\r?\n$/);
  await ask();
  assert.equal(children.length, 1);
  children[0].stdin.end();
  while (children[0].exitCode === null) await sleep(20);
  await ask();
  assert.equal(children.length, 2);
});

test('a reply cut before its end, a silent child and one that cannot start are failed reads, and the child is ended (#978)', async () => {
  await assert.rejects(residentTable(standIn('cut'))(), { message: 'the table ended early' });
  const started: TableChild[] = [];
  const silent = residentTable(() => {
    const child = standIn('silent')();
    started.push(child);
    return child;
  }, 300);
  await assert.rejects(silent(), { message: 'no table in time' });
  assert.equal(await gone(started[0].pid ?? assert.fail('no child')), true);
  await assert.rejects(residentTable(() => spawn('hive-no-such-program', [], { stdio: ['pipe', 'pipe', 'ignore'] }))());
});

test('a reply past its size is a failed read (#978)', async () => {
  const flood = (): TableChild => spawn(process.execPath, ['-e', "process.stdin.once('data', () => { process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000); })"], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  await assert.rejects(residentTable(flood, 15_000, 1000)(), { message: 'the table is too long' });
});

test('on the Windows lane one PowerShell answers two tables with this process in them, and ends by itself when idle (#978)', { skip: ONLY_WIN32, timeout: 60_000 }, async (t) => {
  const children: TableChild[] = [];
  const winTable = residentTable(() => {
    const child = startTablePowerShell(2000);
    children.push(child);
    return child;
  });
  t.after(() => { for (const child of children) child.kill(); });
  for (const _ of [1, 2]) {
    const rows = await readWin32Processes(fakeProcessIo({ winTable }), new Set());
    const own = rows.find(({ pid }) => pid === process.pid);
    assert.ok(own !== undefined && own.name === 'node' && own.ram > 0 && Math.abs(own.startedAt - (Date.now() - process.uptime() * 1000)) < 5000, JSON.stringify(own));
  }
  assert.equal(children.length, 1);
  assert.equal(await gone(children[0].pid ?? assert.fail('no pid')), true, 'its own limit ends it');
});
