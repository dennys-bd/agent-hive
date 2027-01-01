// The process table on Windows (#978). A PowerShell takes 0.3 s to start and 40 ms to list, so one stays up while tables are asked for; it holds
// some 100 MB, so it ends by itself when they stop. That limit is the script's own: a child of a worker thread outlives the thread's terminate().
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { residentPowerShell } from '../platform-commands.js';
import { withoutPsModulePath } from '../win-procs.js';
import { scriptName } from './script-name.js';
import type { ProcessIo, RawProcess } from './types.js';

export type TableChild = ChildProcessByStdio<Writable, Readable, null>;

const TABLE_TIMEOUT_MS = 15_000; // a cold 5.1 on a loaded machine, as win-procs.ts bounds it
const MS_PER_MINUTE = 60_000;
const UNITS_PER_MS = 10_000; // Win32_Process counts cpu in 100 ns
const TABLE_MAX_CHARS = 64 * 1024 * 1024; // as win-procs.ts: command lines can be long
const END = /(?:^|\n)end\r?\n$/;
const END_TAIL = 8; // longer than the end line, so each chunk tests the tail alone

/** One table per line read, closed by an `end` line. The stream's own reader: [Console]::In has no asynchronous read in 5.1. No cmdlet (#970). */
export const tableScript = (idleMs: number): string[] => [
  "$ErrorActionPreference = 'Stop'",
  '$utf8 = [System.Text.Encoding]::UTF8',
  '$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput())',
  "$query = [wmisearcher]'SELECT ProcessId, ParentProcessId, CreationDate, KernelModeTime, UserModeTime, WorkingSetSize, Name, CommandLine FROM Win32_Process'",
  "function B($value) { if ($null -eq $value) { '' } else { [Convert]::ToBase64String($utf8.GetBytes([string]$value)) } }",
  'while ($true) {',
  '  $line = $reader.ReadLineAsync()',
  `  if (-not $line.Wait(${idleMs})) { [Environment]::Exit(0) }`,
  '  if ($null -eq $line.Result) { [Environment]::Exit(0) }',
  '  foreach ($p in $query.Get()) {',
  "    [Console]::Out.WriteLine(('{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}' -f $p['ProcessId'], $p['ParentProcessId'], $p['CreationDate'], $p['KernelModeTime'], $p['UserModeTime'], $p['WorkingSetSize'], (B $p['Name']), (B $p['CommandLine'])))",
  '  }',
  "  [Console]::Out.WriteLine('end')",
  '}',
];

export function startTablePowerShell(idleMs: number): TableChild {
  const [file, args] = residentPowerShell(tableScript(idleMs));
  return spawn(file, [...args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: withoutPsModulePath(process.env) });
}

// One question to one child. It settles once; what fails ends the child, whose next reply could not be told from this one's rest
function exchange(child: TableChild, timeoutMs: number, maxChars: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    const settle = (finish: () => void): void => {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.off('close', onClose);
      child.off('error', onError);
      finish();
    };
    const fail = (why: string): void => settle(() => {
      child.kill();
      reject(new Error(why)); // never the text: it holds command lines
    });
    const onData = (chunk: string): void => {
      text += chunk;
      if (END.test(text.slice(-END_TAIL))) settle(() => resolve(text));
      else if (text.length > maxChars) fail('the table is too long');
    };
    const onClose = (): void => fail('the table ended early');
    const onError = (): void => fail('the table could not start');
    const timer = setTimeout(() => fail('no table in time'), timeoutMs);
    child.stdout.on('data', onData);
    child.on('close', onClose);
    child.on('error', onError);
    child.stdin.write('table\n');
  });
}

/** Asks one child table after table, starting it with the first and again after it ended. One question at a time, which thread.ts sees to. */
export function residentTable(start: () => TableChild, timeoutMs = TABLE_TIMEOUT_MS, maxChars = TABLE_MAX_CHARS): () => Promise<string> {
  let child: TableChild | undefined;
  const connect = (): TableChild => {
    const started = start();
    const forget = (): void => { if (child === started) child = undefined; };
    started.on('exit', forget);
    started.on('error', forget);
    started.stdin.on('error', () => undefined); // it ended with a question on its way: its close answers
    started.stdout.setEncoding('utf8');
    return started;
  };
  return async () => {
    child ??= connect();
    const asked = child;
    try {
      return await exchange(asked, timeoutMs, maxChars);
    } catch (err) {
      if (child === asked) child = undefined;
      throw err;
    }
  };
}

/** Git's sh.exe breaks the parent chain at every exec (win-stop.ts, #971), but MSYS shows its processes' environments: each one's tag, then each
 *  one's Windows pid, by its MSYS pid. -s: one that ended meanwhile is no error. */
export const TAGS_SCRIPT = 'grep -Hazs "^HIVE_PTY_ID=" /proc/[0-9]*/environ; grep -Hs "" /proc/[0-9]*/winpid; exit 0';

function parseTags(stdout: string, ids: ReadonlySet<string>): ReadonlyMap<number, string> {
  const entries = stdout.split(/[\0\r\n]+/);
  const found = (pattern: RegExp): [string, string][] => entries.flatMap((entry): [string, string][] => {
    const match = pattern.exec(entry);
    return match === null ? [] : [[match[1], match[2]]];
  });
  const winpids = new Map(found(/^\/proc\/(\d+)\/winpid:(\d+)$/));
  return new Map(found(/^\/proc\/(\d+)\/environ:HIVE_PTY_ID=(\S+)$/).flatMap(([pid, id]): [number, string][] => {
    const winpid = winpids.get(pid);
    return winpid === undefined || !ids.has(id) ? [] : [[Number(winpid), id]];
  }));
}

const CIM_DATE = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.(\d{3})\d{3}([+-]\d{3})$/;
function startOf(date: string): number | undefined {
  const match = CIM_DATE.exec(date);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second, ms, offset] = match.slice(1).map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offset * MS_PER_MINUTE;
}

const decoded = (text: string): string => Buffer.from(text, 'base64').toString('utf8');
const WORD = /(?:"[^"]*"|[^\s"])+/g; // a word with its quotes respected
const argvOf = (line: string): string[] => (line.match(WORD) ?? []).slice(1).map((word) => word.replaceAll('"', ''));

function parseRow(line: string, tags: ReadonlyMap<number, string>): RawProcess[] {
  const fields = line.split('|');
  if (fields.length !== 8) return [];
  const [pid, ppid, startKey, kernel, user, ram, name, command] = fields;
  const startedAt = startOf(startKey);
  if (startedAt === undefined) return []; // the System Idle Process has no start
  const program = decoded(name).replace(/\.exe$/i, '');
  return [{
    pid: Number(pid), ppid: Number(ppid), startKey, startedAt, name: program, script: scriptName(program, argvOf(decoded(command))),
    cpuMs: (Number(kernel) + Number(user)) / UNITS_PER_MS, ram: Number(ram), tag: tags.get(Number(pid)),
  }];
}

export async function readWin32Processes(io: ProcessIo, ids: ReadonlySet<string>): Promise<RawProcess[]> {
  const [table, tags] = await Promise.all([io.winTable(), io.msysTags().catch(() => '')]); // without Git the parent chain alone answers
  const byPid = parseTags(tags, ids);
  return table.split(/\r?\n/).flatMap((line) => parseRow(line, byPid));
}
