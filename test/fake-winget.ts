import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const POLL_MS = 20;
const UNTIL_MS = 20_000; // a node start on a loaded runner

/** argvFile: where it writes the argv it got. cwdFile: the folder it runs in. pidsFile: it starts a child of its own, writes both pids there and never ends. */
export interface FakeWinget { argvFile?: string; cwdFile?: string; out?: string; err?: string; code?: number; pidsFile?: string }

const SCRIPT = [
  "const fs = require('node:fs');",
  'if (o.argvFile) fs.writeFileSync(o.argvFile, JSON.stringify(process.argv.slice(1)));',
  'if (o.cwdFile) fs.writeFileSync(o.cwdFile, process.cwd());',
  "process.stdout.write(o.out ?? '');",
  "process.stderr.write(o.err ?? '');",
  'if (o.pidsFile) {',
  "  const g = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  "  fs.writeFileSync(o.pidsFile, process.pid + ' ' + g.pid + ';');",
  '  setInterval(() => {}, 1000);',
  '} else process.exitCode = o.code ?? 0;',
];

/** A winget that is node running a script, on every OS: the command the runner puts the argv after. */
export const fakeWinget = (options: FakeWinget = {}): readonly string[] =>
  [process.execPath, '-e', [`const o = ${JSON.stringify(options)};`, ...SCRIPT].join('\n'), '--'];

export async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + UNTIL_MS;
  while (!check()) {
    assert.ok(Date.now() < deadline, `waited for ${what}`);
    await sleep(POLL_MS);
  }
}

/** The pids of a held fake and of its child, once it wrote them. */
export async function pidsIn(file: string): Promise<[number, number]> {
  const deadline = Date.now() + UNTIL_MS;
  for (;;) {
    const match = /^(\d+) (\d+);$/.exec(await readFile(file, 'utf8').catch(() => ''));
    if (match !== null) return [Number(match[1]), Number(match[2])];
    assert.ok(Date.now() < deadline, 'waited for the fake winget to start');
    await sleep(POLL_MS);
  }
}
