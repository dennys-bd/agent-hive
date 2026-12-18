import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DIFF_MAX_BYTES } from '../../src/diff.js';
import { PATCH_MAX } from '../../src/evaluate-prompt.js';
import { assertBlind, blindTells, bundleFiles, hasTell, pluginSubagents, REDACTED, scrub, writeBundle } from '../../src/benchmark/blind.js';
import type { BenchMetrics } from '../../src/types.js';
import { tempDir } from '../temp-dir.js';
import { arm, experiment } from './fixtures.js';

const EXP = experiment({
  arms: [{ ...arm('a1', 'A'), name: 'Control' }, { ...arm('a2', 'B', { stages: { Build: { prompt: '/superpowers:executing-plans {title}' } }, plugins: ['/plugins/superpowers'] }), name: 'Turbo' }],
  blindness: { on: true, forbiddenWords: ['benchmark'] },
});
const TELLS = blindTells(EXP, ['code-reviewer']);
const METRICS: BenchMetrics = {
  tokens: 5, costUsd: 0, ms: 6, waitingMs: 0, restarts: { count: 1, where: ['RUNTOK-1 build'] }, diff: { files: 1, insertions: 1, deletions: 0 },
  tasks: [{ key: 'RUNTOK-1', title: 'One', tokens: 5, ms: 6, waitingMs: 0, stages: [], restarts: 1, stageTokens: [] }],
};

test('blindTells names every arm, each stage skill with and without its slash, a hyphenated one without its namespace too, every plugin folder, the pinned subagents and the forbidden words; scrub leaves none and never touches a lone letter (#474)', () => {
  const text = 'Ran /hive:build, then hive:plan; /superpowers:executing-plans and executing-plans; the Turbo setup beat Control; code-reviewer agreed; benchmark. A and B stay.';
  const scrubbed = scrub(text, TELLS);
  assert.equal(hasTell(scrubbed, TELLS), false, scrubbed);
  assert.ok(scrubbed.startsWith(`Ran ${REDACTED}, then ${REDACTED}; ${REDACTED} and ${REDACTED}; the ${REDACTED} setup beat ${REDACTED}`), scrubbed);
  assert.ok(scrubbed.endsWith('A and B stay.'), scrubbed);
  const longer = 'pre-executing-plans, executing-plans-b and hive:planner';
  assert.equal(scrub(longer, TELLS), longer, 'a tell inside a longer word is left alone');
});

test('a namespaced skill named by an ordinary word is a tell only as its full call, so the judge still reads build in a diff (#1222)', () => {
  const tells = blindTells(experiment({ arms: [{ ...arm('a1', 'A', { stages: { Build: { prompt: '/hive:build {title}' } } }), name: 'Control' }], blindness: { on: true, forbiddenWords: [] } }), []);
  assert.equal(scrub('pnpm build && node build.mjs', tells), 'pnpm build && node build.mjs');
  assert.equal(scrub('ran /hive:build, then hive:build', tells), `ran ${REDACTED}, then ${REDACTED}`);
});

test('the bundle holds the scrubbed patch, metrics with task-N keys, findings by collector-N, scenarios with every walk\'s notes and the renamed shots; assertBlind passes on it (#474)', async (t) => {
  const dir = await tempDir(t, 'bundle-');
  await writeFile(join(dir, '1-S1-1.png'), 'png');
  const files = bundleFiles({
    patch: '+ /hive:build was here\n', metrics: METRICS,
    collectors: [{ name: 'hive:code-reviewer · quality', status: 'warn', summary: '1 findings', findings: [{ file: 'a.ts', finding: 'superpowers left a TODO' }] }],
    scenarios: [{ id: 'S1', title: 'Sign in', text: 't' }], results: [{ id: 'S1', passed: 1, total: 1, screenshots: ['1-S1-1.png'] }],
    walks: [[{ scenario: 'S1', passed: true, notes: 'the Turbo header showed', screenshots: ['1-S1-1.png'] }]], screens: dir,
  }, TELLS);
  assert.deepEqual(files.map((f) => f.name), ['diff.patch', 'metrics.json', 'findings.json', 'scenarios.json', 'tests.json', 'screens/S1-1-1.png']);
  assert.doesNotThrow(() => assertBlind(files, TELLS, ['A', 'B']));
  const text = (name: string): string => files.find((f) => f.name === name)?.text ?? '';
  assert.match(text('findings.json'), /"collector": "collector-1"/);
  assert.equal(text('findings.json').includes('code-reviewer'), false);
  assert.match(text('metrics.json'), /"key": "task-1"/);
  assert.equal(text('metrics.json').includes('RUNTOK'), false);
  assert.match(text('scenarios.json'), /"notes": \[\n\s+"the \[redacted\] header showed"/);
  await writeBundle(join(dir, 'bundle'), files);
  assert.deepEqual((await readdir(join(dir, 'bundle'), { recursive: true })).sort(), ['diff.patch', 'findings.json', 'metrics.json', 'scenarios.json', 'screens', join('screens', 'S1-1-1.png'), 'tests.json']);
  assert.equal(await readFile(join(dir, 'bundle', 'diff.patch'), 'utf8'), `+ ${REDACTED} was here\n`);
});

test('assertBlind refuses an arm letter in a name or any tell in a name or a text; a letter in a text passes (#474)', () => {
  for (const name of ['screens/b-1-1.png', 'screens/S1-A-1.png', 'code-reviewer.json']) assert.throws(() => assertBlind([{ name, text: '' }], TELLS, ['A', 'B']), /would name the arm/, name);
  assert.throws(() => assertBlind([{ name: 'diff.patch', text: 'uses executing-plans' }], TELLS, ['A', 'B']), /would name the arm: diff\.patch/);
  assert.doesNotThrow(() => assertBlind([{ name: 'diff.patch', text: 'A B' }, { name: 'screens/S1-1-2.png' }], TELLS, ['A', 'B']));
});

test('pluginSubagents names every agent file of the pinned plugin, rendered or not; none without the folder (#474)', async (t) => {
  const dir = await tempDir(t, 'plugin-');
  await mkdir(join(dir, 'agents'));
  for (const file of ['planner.md', 'code-reviewer.md.liquid', 'README.txt']) await writeFile(join(dir, 'agents', file), '');
  assert.deepEqual(await pluginSubagents(dir), ['code-reviewer', 'planner']);
  assert.deepEqual(await pluginSubagents(join(dir, 'none')), []);
});

test('writeBundle writes a fresh folder (#105)', async (t) => {
  const dir = await tempDir(t, 'blind-');
  await writeFile(join(dir, 'shot.png'), 'png');
  await mkdir(join(dir, 'bundle', 'stale'), { recursive: true });
  await writeBundle(join(dir, 'bundle'), [{ name: 'screens/S1-1-1.png', copyFrom: join(dir, 'shot.png') }, { name: 'diff.patch', text: '+x' }]);
  assert.deepEqual((await readdir(join(dir, 'bundle'), { recursive: true })).sort(), ['diff.patch', 'screens', join('screens', 'S1-1-1.png')]);
});

const BARE = { patch: '', collectors: [], scenarios: [], results: [], walks: [], screens: '/none' };
const fileText = (files: readonly { name: string; text?: string }[], name: string): string | undefined => files.find((f) => f.name === name)?.text;

test("tests.json holds the suite's outcome without its exit code, the tail scrubbed; null when the seed has no test command (#1100)", () => {
  assert.equal(fileText(bundleFiles(BARE, TELLS), 'tests.json'), 'null\n');
  const failed = bundleFiles({ ...BARE, tests: { passed: false, exitCode: null, reason: 'timeout', tail: 'FAIL Turbo spec\n1 failed' } }, TELLS);
  assert.deepEqual(JSON.parse(fileText(failed, 'tests.json') ?? ''), { passed: false, reason: 'timeout', tail: `FAIL ${REDACTED} spec\n1 failed` });
  assert.deepEqual(JSON.parse(fileText(bundleFiles({ ...BARE, tests: { passed: true, exitCode: 0, tail: 'ok' } }, TELLS), 'tests.json') ?? ''), { passed: true, tail: 'ok' });
  assert.doesNotThrow(() => assertBlind(failed, TELLS, ['A', 'B']));
});

test('metrics.json leaves out the tests a run stored before #1100 still holds (#1100)', () => {
  const stored = { ...METRICS, tests: { green: 1, total: 1 } } as BenchMetrics;
  const files = bundleFiles({ patch: '', metrics: stored, collectors: [], scenarios: [], results: [], walks: [], screens: '/none' }, TELLS);
  assert.equal(files.find((f) => f.name === 'metrics.json')?.text?.includes('"tests"'), false);
});

const INPUT = { collectors: [], scenarios: [], results: [], walks: [], screens: '' };
const patchOf = (files: number, lineSize: number): string =>
  Array.from({ length: files }, (_, i) => `diff --git a/f${i}.ts b/f${i}.ts\n+${'x'.repeat(lineSize)}\n`).join('');

test('the bundle\'s diff.patch carries the whole diff past PATCH_MAX, every changed file in it (#1117)', () => {
  const patch = patchOf(40, 4_000);
  assert.ok(patch.length > PATCH_MAX);
  const text = bundleFiles({ ...INPUT, patch }, TELLS).find((f) => f.name === 'diff.patch')?.text ?? '';
  for (let i = 0; i < 40; i += 1) assert.ok(text.includes(`diff --git a/f${i}.ts b/f${i}.ts`), `f${i}.ts`);
  assert.equal(text, patch);
});

test('the bundle\'s diff.patch is cut only past DIFF_MAX_BYTES, with a line saying so (#1117)', () => {
  const text = bundleFiles({ ...INPUT, patch: 'y'.repeat(DIFF_MAX_BYTES + 5) }, TELLS).find((f) => f.name === 'diff.patch')?.text ?? '';
  assert.ok(text.startsWith('y'.repeat(DIFF_MAX_BYTES)));
  assert.match(text, new RegExp(`\\n\\[diff cut at ${DIFF_MAX_BYTES} characters\\]$`));
});
