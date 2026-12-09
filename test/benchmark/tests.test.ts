import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { SpawnOptions } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SampleChild } from '../../src/benchmark/browser.js';
import { appendLog, appendTail, LINE_MAX, LOG_MAX_CHARS, logText, runTests, STORED_LINES, type TestsDeps } from '../../src/benchmark/tests.js';
import { assertMode } from '../posix-only.js';
import { tempDir } from '../temp-dir.js';

const HALF_HOUR = 30 * 60_000;

type FakeChild = SampleChild & { exitCode: number | null; stdout: PassThrough; stderr: PassThrough; isGone: boolean; finish(code: number | null, leavesHolder?: boolean): void; fail(): void };
function fakeChild(): FakeChild {
  const events = new EventEmitter();
  const child: FakeChild = {
    pid: 4242, exitCode: null, stdout: new PassThrough(), stderr: new PassThrough(), isGone: false,
    once: (event, listener) => events.once(event, listener),
    finish: (code, leavesHolder = false) => {
      if (child.exitCode !== null || child.isGone) return;
      child.exitCode = code;
      events.emit('exit');
      if (leavesHolder) return; // a process that left the group holds the pipes: close never comes
      child.isGone = true;
      // close comes once both streams ended, as a ChildProcess's does
      void Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')]).then(() => events.emit('close'));
      child.stdout.end();
      child.stderr.end();
    },
    fail: () => { events.emit('error', new Error('spawn ENOENT')); },
  };
  return child;
}

// One runTests over a fake child; `script` drives it once runTests is listening. The schedule never fires unless the patch says so
async function runWith(t: TestContext, script: (child: FakeChild) => void, patch: Partial<TestsDeps> = {}) {
  const dir = await tempDir(t, 'tests-');
  const child = fakeChild();
  const calls: { file: string; args: readonly string[]; options: SpawnOptions }[] = [];
  const kills: [number, NodeJS.Signals | 0][] = [];
  const deps: TestsDeps = {
    logFile: join(dir, 'tests.log'), env: { SHELL: '/bin/zsh', PATH: '/bin', HIVE_SECRET: 's' }, schedule: () => () => undefined,
    spawnSample: (file, args, options) => { calls.push({ file, args, options }); setImmediate(() => script(child)); return child; },
    kill: (pid, signal) => {
      if (signal === 0 || child.isGone) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); // the group is empty once the shell exited
      kills.push([pid, signal]);
      if (signal === 'SIGTERM') child.finish(null);
    },
    ...patch,
  };
  const result = await runTests('pnpm test', '/eval/worktree', HALF_HOUR, deps);
  return { result, calls, kills, logFile: deps.logFile, log: await readFile(deps.logFile, 'utf8') };
}

test("runTests runs the seed's test command through $SHELL -c in the worktree, detached, output piped, without the Hive's env and with CI=1; exit 0 passes (#1100)", async (t) => {
  const r = await runWith(t, (c) => { c.stdout.write('12 passed\n'); c.finish(0); });
  assert.deepEqual(r.calls.map((c) => [c.file, c.args]), [['/bin/zsh', ['-c', 'pnpm test']]]);
  const options = r.calls[0]?.options;
  assert.deepEqual([options?.cwd, options?.detached, options?.stdio], ['/eval/worktree', true, ['ignore', 'pipe', 'pipe']]);
  assert.deepEqual([options?.env?.CI, options?.env?.PATH, options?.env?.HIVE_SECRET], ['1', '/bin', undefined]);
  assert.deepEqual(r.result, { passed: true, exitCode: 0, tail: '12 passed' });
  assert.equal(r.log, '12 passed');
  await assertMode(t, r.logFile, 0o600);
});

test('a non-zero exit fails with its code and no reason; stdout and stderr are kept together (#1100)', async (t) => {
  const r = await runWith(t, (c) => { c.stdout.write('1 failed\n'); c.stderr.write('Error: expected 2\n'); c.finish(2); });
  assert.deepEqual({ ...r.result, tail: r.result.tail.split('\n').sort() }, { passed: false, exitCode: 2, tail: ['1 failed', 'Error: expected 2'] });
});

test('a timeout stops the process group and fails with the minutes it had (#1100)', async (t) => {
  const asked: number[] = [];
  const r = await runWith(t, (c) => { c.stdout.write('still running\n'); }, { schedule: (ms, fire) => { asked.push(ms); setImmediate(fire); return () => undefined; } });
  assert.deepEqual(asked, [HALF_HOUR]);
  assert.deepEqual(r.kills, [[-4242, 'SIGTERM']]);
  assert.deepEqual(r.result, { passed: false, exitCode: null, reason: 'timeout', tail: 'still running' });
});

test('a suite whose pipes a leftover process holds still passes on its exit code, and the leftover group is stopped (#1100)', async (t) => {
  let child: FakeChild | undefined;
  const r = await runWith(t, (c) => { child = c; c.stdout.write('ok\n'); c.finish(0, true); }, { drainMs: 10, schedule: () => () => undefined });
  assert.deepEqual(r.result, { passed: true, exitCode: 0, tail: 'ok' });
  assert.deepEqual(r.kills, [[-4242, 'SIGTERM']]);
  assert.equal(child?.stdout.destroyed, true);
});

test('a timer that fires after the exit does not turn a finished suite into a timeout (#1100)', async (t) => {
  let fire = (): void => undefined;
  const r = await runWith(t, (c) => { c.finish(0, true); fire(); }, { drainMs: 10, schedule: (_ms, f) => { fire = f; return () => undefined; } });
  assert.deepEqual(r.result, { passed: true, exitCode: 0, tail: '' });
});

test('a spawn that fails is a failed suite with its reason and an empty log (#1100)', async (t) => {
  const r = await runWith(t, (c) => c.fail());
  assert.deepEqual(r.result, { passed: false, exitCode: null, reason: 'not-started', tail: '' });
  assert.equal(r.log, '');
});

test('a spawn that throws is a failed suite that did not start, never a rejection (#1100)', async (t) => {
  const thrower = () => { throw new TypeError('ERR_INVALID_ARG_VALUE'); };
  const r = await runWith(t, () => undefined, { spawnSample: thrower });
  assert.deepEqual(r.result, { passed: false, exitCode: null, reason: 'not-started', tail: '' });
  assert.equal(r.log, '');
});

test('an aborted evaluation stops the group: a detached suite must not outlive the Hive (#1100)', async (t) => {
  const controller = new AbortController();
  const r = await runWith(t, () => controller.abort(), { signal: controller.signal });
  assert.deepEqual(r.kills, [[-4242, 'SIGTERM']]);
  assert.deepEqual(r.result, { passed: false, exitCode: null, reason: 'stopped', tail: '' });
});

test('the log keeps the whole output and the result the last 40 lines, a line split across chunks read whole (#1100, #1120)', async (t) => {
  const lines = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`);
  const text = `${lines.join('\n')}\n`;
  const r = await runWith(t, (c) => { c.stdout.write(text.slice(0, 1001)); c.stdout.write(text.slice(1001)); c.finish(1); });
  assert.deepEqual(r.log.split('\n'), lines);
  assert.deepEqual(r.result.tail.split('\n'), lines.slice(-STORED_LINES));
});

test('a failure printed before 300 passing lines stays in tests.log (#1120)', async (t) => {
  const passing = Array.from({ length: 300 }, (_, i) => `✓ file ${i + 1}`).join('\n');
  const r = await runWith(t, (c) => { c.stdout.write('not ok 1 - node test\n[node] exited with code 1\n'); c.stdout.write(`${passing}\n`); c.finish(1); });
  assert.ok(r.log.startsWith('not ok 1 - node test\n[node] exited with code 1\n'));
  assert.equal(r.result.tail.includes('not ok'), false);
});

test('an output over the cap keeps its first half, a cut marker and its last half (#1120)', async (t) => {
  const big = `${'h'.repeat(LOG_MAX_CHARS)}${'t'.repeat(LOG_MAX_CHARS)}`;
  const r = await runWith(t, (c) => { c.stdout.write('FAIL head\n'); c.stdout.write(big); c.stdout.write('\nlast line\n'); c.finish(1); });
  const [head = '', rest = ''] = r.log.split('\n[');
  assert.equal(head.length, LOG_MAX_CHARS / 2);
  assert.ok(head.startsWith('FAIL head\n'));
  assert.match(rest, /^\d+ characters cut\]\nt+\nlast line$/);
});

test('appendLog fills the head, then rolls the tail and counts the cut; logText joins them (#1120)', () => {
  const empty = { head: '', tail: '', cut: 0 };
  const fill = (chunks: string[]) => chunks.reduce((log, chunk) => appendLog(log, chunk, 8), empty);
  assert.equal(logText(fill(['abc\n']), 8), 'abc');
  assert.equal(logText(fill(['abcd', 'efgh', 'ijkl']), 8), 'abcd\n[4 characters cut]\nijkl');
  const rolled = fill(['abcd', 'efgh', 'ijkl', 'mnop', 'q']);
  assert.deepEqual([rolled.tail, rolled.cut], ['mnopq', 8]); // cut back to max / 2 only once the tail passed max
  assert.equal(logText(rolled, 8), 'abcd\n[9 characters cut]\nnopq');
  assert.equal(logText(fill(['\u001b[31mred\u001b[0m']), 8), 'red');
});

test('appendTail continues the open line and keeps max + 1 entries, the last one open (#1100)', () => {
  assert.deepEqual(appendTail([], 'a\nb', 5), ['a', 'b']);
  assert.deepEqual(appendTail(['a', 'b'], 'c\nd\n', 5), ['a', 'bc', 'd', '']);
  assert.deepEqual(appendTail(['1', '2', '3'], '\n4\n5', 2), ['3', '4', '5']);
});

test('appendTail caps every line, the open one too, and strips ANSI escapes (#1100)', () => {
  const long = 'x'.repeat(LINE_MAX * 3);
  assert.deepEqual(appendTail([], long, 5), ['x'.repeat(LINE_MAX)]);
  assert.deepEqual(appendTail(['x'.repeat(LINE_MAX - 1)], 'yyy\nz', 5), ['x'.repeat(LINE_MAX - 1) + 'y', 'z']);
  assert.deepEqual(appendTail([], '\u001b[31mred\u001b[0m ok\n', 5), ['red ok', '']);
});
