import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetected, type DetectedLists } from '../src/detected.js';

const BEFORE: DetectedLists = { agents: [{ agent: 'claude', available: false }], tools: [] };
const AFTER: DetectedLists = { agents: [{ agent: 'claude', available: true, version: '2.1.0' }], tools: [{ tool: 'git', available: true, version: 'git version 2.47.0' }] };

test('recheck replaces both lists, which agents() and tools() answer from then on (#657)', async () => {
  const detected = createDetected(async () => AFTER, BEFORE);
  assert.deepEqual([detected.agents(), detected.tools()], [BEFORE.agents, BEFORE.tools]);
  assert.deepEqual(await detected.recheck(), AFTER);
  assert.deepEqual([detected.agents(), detected.tools()], [AFTER.agents, AFTER.tools]);
});

test('with no initial lists the holder answers none until its first recheck (#657)', async () => {
  const detected = createDetected(async () => AFTER);
  assert.deepEqual([detected.agents(), detected.tools()], [[], []]);
  await detected.recheck();
  assert.deepEqual(detected.agents(), AFTER.agents);
});

test('two rechecks at once run one detection and get the same answer; the next one runs it again (#657)', async () => {
  let runs = 0;
  let release = (): void => undefined;
  const detected = createDetected(async () => {
    runs += 1;
    await new Promise<void>((resolve) => { release = resolve; });
    return AFTER;
  });
  const first = detected.recheck();
  const second = detected.recheck();
  release();
  assert.equal(await first, await second);
  assert.equal(runs, 1);
  const third = detected.recheck();
  release();
  await third;
  assert.equal(runs, 2);
});
