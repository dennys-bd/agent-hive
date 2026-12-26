import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentMachine } from '../src/agent-machine.js';
import { CODEX_MODELS_MAX_AGE_MS, CODEX_MODELS_TIMEOUT_MS, codexModelsCache, parseCodexModels } from '../src/codex-models.js';
import type { Exec } from '../src/types.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';

const LISTED = JSON.stringify({ models: [{ slug: 'gpt-5.6-terra', display_name: 'GPT-5.6 Terra', visibility: 'list' }] });
const TERRA = [{ id: 'gpt-5.6-terra', hint: 'GPT-5.6 Terra' }];
const NEWER = JSON.stringify([{ slug: 'gpt-5.7' }]);

// Each call waits for the test to answer it, so a read in flight stays in flight
function heldExec(): { exec: Exec; calls: { file: string; args: string[]; opts: Parameters<Exec>[2]; answer(stdout: string): void; fail(err: Error): void }[] } {
  const calls: ReturnType<typeof heldExec>['calls'] = [];
  const exec: Exec = (file, args, opts) => new Promise((resolve, reject) => {
    calls.push({ file, args, opts, answer: (stdout) => resolve({ stdout }), fail: reject });
  });
  return { exec, calls };
}
const onLocal = (exec: Exec) => async (): Promise<AgentMachine> => ({ machine: fakeMachine({ exec }) });
const nowhere: AgentMachine = { asked: ['local'] };
// The pick and the read's continuation run on the microtask queue: one macrotask later they have settled
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
function clock(): { now(): number; pass(ms: number): void } {
  let at = 0;
  return { now: () => at, pass: (ms) => { at += ms; } };
}
const quiet = { info: (): void => undefined };

test('parseCodexModels lists visible slugs first, hidden after, display_name as the hint; an entry with no usable slug drops (#257)', () => {
  const stdout = JSON.stringify({ models: [
    { slug: 'gpt-old', display_name: 'GPT old', visibility: 'hide' },
    { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6 Terra', visibility: 'list' },
    { slug: '-bad', visibility: 'list' },
    { display_name: 'no slug' },
    { slug: 'gpt-5.6-terra-mini', display_name: 'gpt-5.6-terra-mini', visibility: 'list' },
  ] });
  assert.deepEqual(parseCodexModels(stdout), [{ id: 'gpt-5.6-terra', hint: 'GPT-5.6 Terra' }, { id: 'gpt-5.6-terra-mini' }, { id: 'gpt-old', hint: 'GPT old' }]);
  assert.deepEqual(parseCodexModels(JSON.stringify([{ slug: 'gpt-x' }])), [{ id: 'gpt-x' }], 'a bare list reads too');
  assert.throws(() => parseCodexModels('not json'));
});

test('creating the cache reads nothing; the first list() answers [] and starts one codex debug models, a second meanwhile none; a first success logs nothing (#694, #1334)', async () => {
  const { exec, calls } = heldExec();
  const lines: string[] = [];
  let picks = 0;
  const pick = async (): Promise<AgentMachine> => { picks += 1; return onLocal(exec)(); };
  const cache = codexModelsCache(pick, { info: (line) => { lines.push(line); } }, clock().now);
  await settled();
  assert.deepEqual([picks, calls.length], [0, 0]);
  assert.deepEqual(cache.list(), []);
  assert.deepEqual(cache.list(), []);
  await settled();
  assert.equal(picks, 1, 'a read in flight: none started');
  assert.deepEqual(calls.map((c) => [c.file, c.args, c.opts]), [['codex', ['debug', 'models'], { timeout: CODEX_MODELS_TIMEOUT_MS }]], 'the local machine\'s call names no env');
  calls[0].answer(LISTED);
  await settled();
  assert.deepEqual(cache.list(), TERRA);
  assert.equal(picks, 1, 'a fresh list: no read');
  assert.deepEqual(lines, []);
});

test('a distro\'s codex is looked for in the folders the pick looked in: ~/.local/bin, and no Windows drive; it is lent no GitHub token (#1334)', async () => {
  const { exec, calls } = heldExec();
  const machine = fakeWsl('Ubuntu', { exec, info: { platform: 'linux', homedir: '/home/u', path: '/opt/bin:/mnt/c/npm:/usr/bin' } });
  const cache = codexModelsCache(async () => ({ machine }), quiet, clock().now);
  cache.list();
  await settled();
  assert.deepEqual(calls.map((c) => [c.file, c.args, c.opts]), [['codex', ['debug', 'models'], { timeout: CODEX_MODELS_TIMEOUT_MS, env: { PATH: '/opt/bin:/usr/bin:/home/u/.local/bin', GH_TOKEN: '' } }]]);
  calls[0].answer(LISTED);
  await settled();
  assert.deepEqual(cache.list(), TERRA);
});

test('a list older than the max age answers at once and starts one background read; a second list() meanwhile starts none (#694)', async () => {
  const { exec, calls } = heldExec();
  const time = clock();
  const cache = codexModelsCache(onLocal(exec), quiet, time.now);
  cache.list();
  await settled();
  calls[0].answer(LISTED);
  await settled();
  time.pass(CODEX_MODELS_MAX_AGE_MS + 1);
  assert.deepEqual(cache.list(), TERRA, 'the old list, at once');
  cache.list();
  await settled();
  assert.equal(calls.length, 2, 'one read for the two opens');
  calls[1].answer(NEWER);
  await settled();
  assert.deepEqual(cache.list(), [{ id: 'gpt-5.7' }]);
});

test('a failed refresh keeps the last list and its age, so the next stale list() tries again (#694)', async () => {
  const { exec, calls } = heldExec();
  const time = clock();
  const cache = codexModelsCache(onLocal(exec), quiet, time.now);
  cache.list();
  await settled();
  calls[0].answer(LISTED);
  await settled();
  time.pass(CODEX_MODELS_MAX_AGE_MS + 1);
  cache.list();
  await settled();
  calls[1].fail(new Error('timed out'));
  await settled();
  assert.deepEqual(cache.list(), TERRA);
  await settled();
  assert.equal(calls.length, 3, 'still stale: this open retries');
});

test('with Codex on no machine nothing runs and nothing is logged, the last list stays, and the next list() picks again (#1334)', async () => {
  const { exec, calls } = heldExec();
  const lines: string[] = [];
  const time = clock();
  let isThere = false;
  let picks = 0;
  const pick = async (): Promise<AgentMachine> => { picks += 1; return isThere ? onLocal(exec)() : nowhere; };
  const cache = codexModelsCache(pick, { info: (line) => { lines.push(line); } }, time.now);
  cache.list();
  await settled();
  assert.deepEqual([cache.list(), calls.length], [[], 0]);
  await settled();
  assert.equal(picks, 2);
  isThere = true;
  cache.list();
  await settled();
  calls[0].answer(LISTED);
  await settled();
  isThere = false;
  time.pass(CODEX_MODELS_MAX_AGE_MS + 1);
  cache.list();
  await settled();
  assert.deepEqual([cache.list(), calls.length, lines], [TERRA, 1, []]);
});

test('hive.log gets a line when the outcome changes: two failures in a row log once, "no machine" between them included, the success after them once (#694, #1334)', async () => {
  const { exec, calls } = heldExec();
  const lines: string[] = [];
  let isThere = true;
  const pick = async (): Promise<AgentMachine> => (isThere ? onLocal(exec)() : nowhere);
  const cache = codexModelsCache(pick, { info: (line) => { lines.push(line); } }, clock().now);
  cache.list();
  await settled();
  calls[0].fail(new Error('codex: command not found\n    at spawn'));
  await settled();
  isThere = false;
  cache.list(); // no good read yet: stale
  await settled();
  isThere = true;
  cache.list();
  await settled();
  calls[1].fail(new Error('codex: command not found'));
  await settled();
  assert.deepEqual(lines, ['launch options: codex debug models gave no list: codex: command not found']);
  cache.list();
  await settled();
  calls[2].answer(LISTED);
  await settled();
  assert.deepEqual(lines.slice(1), ['launch options: codex debug models lists Codex\'s models again']);
});
