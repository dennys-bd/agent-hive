import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createWingetJobs, endState, findWinget, isFound, outputTail, type WingetJobDeps, type WingetJobs } from '../src/machine-local-winget.js';
import { wingetArgs } from '../src/winget.js';
import { fakeLog } from './fakes.js';
import { fakeWinget, pidsIn, until } from './fake-winget.js';
import { gone } from './process-probe.js';
import { tempDir } from './temp-dir.js';

interface Rig { jobs: WingetJobs; events: string[]; lines: string[] }

// Every event as `<tool> <state>`, and `settle` when the end's work ran, so their order is one list
function rig(t: TestContext, over: Partial<WingetJobDeps> = {}): Rig {
  const events: string[] = [];
  const { log, lines } = fakeLog();
  const jobs = createWingetJobs({
    find: () => fakeWinget(), platform: process.platform, env: () => process.env, cwd: process.cwd(), log,
    onState: (tool, state) => { events.push(`${tool} ${state.state}`); },
    ...over,
    settle: async (tool) => {
      events.push('settle');
      return over.settle?.(tool) ?? true;
    },
  });
  t.after(() => jobs.close());
  return { jobs, events, lines };
}
const ended = (r: Rig): Promise<void> => until(() => r.jobs.running() === undefined, 'the job to end');

test('an install runs winget with the table\'s argv; it detects before it says done, and a next one may start (#1337)', async (t) => {
  const argvFile = join(await tempDir(t, 'winget-'), 'argv.json');
  const r = rig(t, { find: () => fakeWinget({ argvFile }) });
  assert.equal(r.jobs.start('gh'), 'started');
  assert.deepEqual([r.jobs.running(), r.jobs.stateOf('gh')], ['gh', { state: 'running' }]);
  await ended(r);
  assert.deepEqual(JSON.parse(await readFile(argvFile, 'utf8')), wingetArgs('gh'));
  assert.deepEqual(r.events, ['gh running', 'settle', 'gh done']);
  assert.deepEqual(r.jobs.stateOf('gh'), { state: 'done', found: true });
  assert.equal(r.jobs.start('glab'), 'started');
  await ended(r);
});

test('winget runs in the folder it is given, never the one the Hive was started in (#1337)', async (t) => {
  const cwd = await tempDir(t, 'winget-');
  const r = rig(t, { cwd, find: () => fakeWinget({ cwdFile: join(cwd, 'cwd') }) });
  r.jobs.start('gh');
  await ended(r);
  assert.equal(await realpath(await readFile(join(cwd, 'cwd'), 'utf8')), await realpath(cwd));
});

test('a second install is refused until the first one\'s end is published, the detection after winget included (#1337)', async (t) => {
  let release = (): void => undefined;
  const settling = new Promise<void>((resolve) => { release = resolve; });
  const r = rig(t, { settle: async () => { await settling; return true; } });
  r.jobs.start('gh');
  assert.deepEqual([r.jobs.start('gh'), r.jobs.start('glab')], ['install_running', 'install_running']);
  await until(() => r.events.includes('settle'), 'winget to end');
  assert.equal(r.jobs.start('glab'), 'install_running');
  r.jobs.cancel('gh'); // winget is gone: nothing to cancel
  release();
  await ended(r);
  assert.deepEqual(r.jobs.stateOf('gh'), { state: 'done', found: true });
});

test('a cancel kills winget and what it started and ends as cancelled; a cancel of another tool changes nothing (#1337)', { timeout: 60_000 }, async (t) => {
  const pidsFile = join(await tempDir(t, 'winget-'), 'pids');
  const r = rig(t, { find: () => fakeWinget({ pidsFile }) });
  r.jobs.start('codex');
  const [winget, child] = await pidsIn(pidsFile);
  r.jobs.cancel('gh');
  assert.equal(r.jobs.running(), 'codex');
  r.jobs.cancel('codex');
  await ended(r);
  assert.deepEqual([await gone(winget), await gone(child)], [true, true]);
  assert.deepEqual([r.events, r.jobs.stateOf('codex')], [['codex running', 'settle', 'codex cancelled'], { state: 'cancelled' }]);
});

test('a failure carries winget\'s code and last lines, the log only the code, and the same tool starts again (#1337)', async (t) => {
  let code = 7;
  const r = rig(t, { find: () => fakeWinget({ code, out: 'Found GitHub CLI\r\n', err: 'Installer failed\n' }) });
  r.jobs.start('gh');
  await ended(r);
  const state = r.jobs.stateOf('gh');
  assert.ok(state?.state === 'failed');
  assert.deepEqual([state.exitCode, [...state.lines].sort()], [7, ['Found GitHub CLI', 'Installer failed']]); // two pipes: their order is not fixed
  assert.ok(r.lines.some((line) => line.includes('gh') && line.includes('7')), r.lines.join('\n'));
  assert.ok(!r.lines.some((line) => line.includes('Installer failed')), r.lines.join('\n'));
  code = 0;
  assert.equal(r.jobs.start('gh'), 'started');
  await ended(r);
  assert.deepEqual(r.jobs.stateOf('gh'), { state: 'done', found: true });
});

test('a tool still not seen is done and not found; a detection that throws is logged and frees the slot (#1337)', async (t) => {
  const unseen = rig(t, { settle: async () => false });
  unseen.jobs.start('claude');
  await ended(unseen);
  assert.deepEqual(unseen.jobs.stateOf('claude'), { state: 'done', found: false });
  const broken = rig(t, { settle: async () => { throw new Error('no detection'); } });
  broken.jobs.start('claude');
  await ended(broken);
  assert.deepEqual(broken.jobs.stateOf('claude'), { state: 'done', found: false });
  assert.ok(broken.lines.some((line) => line.startsWith('ERROR') && line.includes('no detection')));
});

test('a winget that cannot start is a failure with no code and no path in its line; with none at all nothing starts (#1337)', async (t) => {
  const missing = join(await tempDir(t, 'winget-'), 'no-winget.exe');
  const r = rig(t, { find: () => [missing] });
  r.jobs.start('gh');
  await ended(r);
  assert.deepEqual(r.jobs.stateOf('gh'), { state: 'failed', exitCode: null, lines: ['winget could not be started'] });
  const none = rig(t, { find: () => undefined });
  assert.deepEqual([none.jobs.isAvailable(), none.jobs.start('gh'), none.jobs.running(), none.events], [false, 'no_winget', undefined, []]);
});

test('the server\'s end kills a running winget and publishes nothing more (#1337)', { timeout: 60_000 }, async (t) => {
  const pidsFile = join(await tempDir(t, 'winget-'), 'pids');
  const r = rig(t, { find: () => fakeWinget({ pidsFile }) });
  r.jobs.start('gh');
  const [winget] = await pidsIn(pidsFile);
  r.jobs.close();
  assert.equal(await gone(winget), true);
  await until(() => r.jobs.running() === undefined, 'the slot to be freed');
  assert.equal(r.jobs.start('gh'), 'install_running', 'nothing starts once closed');
  assert.deepEqual(r.events, ['gh running']);
});

test('the codes that say already installed are done; a restart to finish and any other are failures (#1337)', () => {
  for (const exitCode of [0, 0x8a15002b, 0x8a150061, 0x8a15010d]) assert.deepEqual(endState(false, { exitCode, lines: [] }, true), { state: 'done', found: true });
  for (const exitCode of [1, 0x8a150109, 0x8a15010c]) assert.deepEqual(endState(false, { exitCode, lines: ['x'] }, true), { state: 'failed', exitCode, lines: ['x'] });
  assert.deepEqual(endState(true, { exitCode: 0, lines: [] }, true), { state: 'cancelled' });
});

test('the lines drop spinners, bars, escapes and blanks, join what two chunks split, and keep the last 20 (#1337)', () => {
  const tail = outputTail();
  tail.push('stdout', '   - \r   \\ \r   | \r\n\u001b[32mFound\u001b[0m Git');
  tail.push('stdout', '.Git\r\n  ██████▒▒▒▒  12 MB / 60 MB\r\n\r\n');
  tail.push('stderr', 'no line break');
  assert.deepEqual(tail.lines(), ['Found Git.Git', 'no line break']);
  const long = outputTail();
  long.push('stdout', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'));
  long.push('stdout', `\n${'x'.repeat(600)}`);
  assert.deepEqual([long.lines().length, long.lines()[0], long.lines().at(-1)?.length], [20, 'line 11', 500]);
});

test('winget is found by its full path through a stat that follows no link; a folder, a relative PATH and a .cmd are not it (#1337)', () => {
  const alias = 'C:\\apps\\winget.exe';
  const stat = (files: Record<string, boolean>) => (file: string) => {
    if (!(file in files)) throw new Error('ENOENT');
    return { isDirectory: () => files[file] === true };
  };
  assert.deepEqual(findWinget('win32', { Path: 'C:\\none;C:\\apps' }, stat({ [alias]: false })), [alias]);
  assert.equal(findWinget('win32', { Path: 'C:\\apps' }, stat({ [alias]: true })), undefined);
  assert.equal(findWinget('win32', { Path: 'apps;.' }, stat({ 'apps\\winget.exe': false, 'winget.exe': false })), undefined);
  assert.equal(findWinget('win32', { Path: 'C:\\apps', PATHEXT: '.CMD;.EXE' }, stat({ 'C:\\apps\\winget.cmd': false })), undefined);
  assert.equal(findWinget('darwin', { PATH: '/bin' }, () => ({ isDirectory: () => false })), undefined);
});

test('git is found by its shell, every other tool by the lists (#1337)', () => {
  const lists = { agents: [{ agent: 'claude' as const, available: true }, { agent: 'codex' as const, available: false }], tools: [{ tool: 'git' as const, available: true }, { tool: 'gh' as const, available: true }] };
  assert.deepEqual([isFound('git', lists, false), isFound('git', lists, true), isFound('claude', lists, false), isFound('codex', lists, true), isFound('gh', lists, false), isFound('glab', lists, true)], [false, true, true, false, true, false]);
});
