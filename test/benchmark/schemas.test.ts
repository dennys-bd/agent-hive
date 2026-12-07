import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARM_OVERRIDES, SEED, STAGE_OVERRIDE } from '../../src/benchmark/schemas.js';
import { DRAFT_DESCRIPTION } from '../../src/mcp-benchmark.js';
import { experiment } from './fixtures.js';

test('arm overrides refuse an items key that is not an item id, which would drop the experiment on the next load (#462)', () => {
  assert.equal(ARM_OVERRIDES.safeParse({ items: { 'a/../b': 'v1' } }).success, false);
  assert.equal(ARM_OVERRIDES.safeParse({ stages: { Build: { agent: 'codex', model: null } } }).success, true);
});

test('arm overrides key stages by name, never __proto__, and hold no flow (#536)', () => {
  // zod drops a __proto__ key on its own: what reaches mergeArm holds no such stage
  const parsed = ARM_OVERRIDES.safeParse(JSON.parse('{"stages":{"__proto__":{"agent":"codex"}}}'));
  assert.ok(parsed.success);
  assert.equal(Object.hasOwn(parsed.data.stages ?? {}, '__proto__'), false);
  assert.equal(ARM_OVERRIDES.safeParse({ flow: {} }).success, false);
});

test("STAGE_OVERRIDE takes only the editable fields; a null model is the agent's default (#536)", () => {
  assert.equal(STAGE_OVERRIDE.safeParse({ agent: 'codex', model: null }).success, true);
  for (const bad of [{ from: {} }, { model: '' }, { skill: 'Bad Name' }, { threshold: 11 }, { commands: [] }]) assert.equal(STAGE_OVERRIDE.safeParse(bad).success, false, JSON.stringify(bad));
});

test("a seed without withNestedRepos is refused; true and false are taken; benchmark_draft's description names the field (#1087)", () => {
  const { withNestedRepos: _on, ...without } = experiment().seed;
  assert.equal(SEED.safeParse(without).success, false);
  assert.equal(SEED.safeParse({ ...without, withNestedRepos: 'no' }).success, false);
  for (const value of [true, false]) assert.equal(SEED.safeParse({ ...without, withNestedRepos: value }).success, true, String(value));
  assert.match(DRAFT_DESCRIPTION, /withNestedRepos/);
});

test("SEED takes tests { command, timeoutMs }: no tests, a timeoutMs of 0 or a fraction, or an extra key is refused; benchmark_draft names seed.tests (#1100)", () => {
  const { tests: _tests, ...without } = experiment().seed;
  assert.equal(SEED.safeParse(without).success, false);
  for (const tests of [{ command: '', timeoutMs: 1 }, { command: 'pnpm test', timeoutMs: 1_800_000 }, { command: 'x', timeoutMs: 24 * 3_600_000 }]) assert.equal(SEED.safeParse({ ...without, tests }).success, true, JSON.stringify(tests));
  for (const tests of [{ command: 'pnpm test', timeoutMs: 0 }, { command: 'pnpm test', timeoutMs: 1.5 }, { command: 'pnpm test', timeoutMs: 24 * 3_600_000 + 1 }, { command: 'pnpm\0test', timeoutMs: 60_000 }, { command: 1, timeoutMs: 60_000 }, { command: '', timeoutMs: 60_000, cwd: 'x' }]) {
    assert.equal(SEED.safeParse({ ...without, tests }).success, false, JSON.stringify(tests));
  }
  assert.match(DRAFT_DESCRIPTION, /seed\.tests \(\{ command, timeoutMs \}\)/);
});
