import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type BlockFacts, optIn, optOut, readChoice, TELEMETRY_FILE, telemetryBlock, telemetryStatus, writeChoice } from '../src/telemetry-consent.js';
import { TELEMETRY_POLICY } from '../src/telemetry-events.js';
import type { TelemetryBlock } from '../src/types.js';
import { fakeLog } from './fakes.js';
import { assertMode } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const NOW = '2026-12-19T12:00:00.000Z';
const blockOf = (env: NodeJS.ProcessEnv, over: Partial<BlockFacts> = {}): { block: TelemetryBlock | undefined; warnings: string[] } => {
  const warnings: string[] = [];
  const block = telemetryBlock({ env, key: 'key', isBenchmarkRun: false, warn: (message) => { warnings.push(message); }, ...over });
  return { block, warnings };
};

test('the blocks apply in their order: DO_NOT_TRACK, the product switch, a CI, no key, a benchmark run (#761)', () => {
  const none = { key: undefined, isBenchmarkRun: true };
  assert.equal(blockOf({ DO_NOT_TRACK: '1', AGENT_HIVE_TELEMETRY_DISABLED: '1', CI: 'true' }, none).block, 'do_not_track');
  assert.equal(blockOf({ AGENT_HIVE_TELEMETRY_DISABLED: 'TRUE', CI: 'true' }, none).block, 'product_disabled');
  for (const name of ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'CIRCLECI', 'BUILDKITE', 'JENKINS_URL', 'TF_BUILD']) assert.equal(blockOf({ [name]: 'anything' }, none).block, 'ci', name);
  assert.equal(blockOf({}, none).block, 'no_key');
  assert.equal(blockOf({}, { isBenchmarkRun: true }).block, 'benchmark_run');
  assert.equal(blockOf({}).block, undefined);
});

test('empty, 0 and false read as unset; any other value too, with one warning that does not hold it (#761)', () => {
  for (const value of ['', '0', 'false']) assert.deepEqual(blockOf({ DO_NOT_TRACK: value, AGENT_HIVE_TELEMETRY_DISABLED: value, CI: value }), { block: undefined, warnings: [] }, value);
  assert.deepEqual(blockOf({ DO_NOT_TRACK: 'my-secret' }), { block: undefined, warnings: ['telemetry: DO_NOT_TRACK has an unknown value, expected 1 or true'] });
});

test('the status: a block wins over the answer; no answer, and a yes to an older list, are pending (#761)', () => {
  const yes = optIn(undefined, NOW);
  assert.deepEqual(telemetryStatus('ci', yes), { state: 'disabled', reason: 'ci' });
  assert.deepEqual(telemetryStatus(undefined, yes), { state: 'enabled' });
  assert.deepEqual(telemetryStatus(undefined, undefined), { state: 'pending' });
  assert.deepEqual(telemetryStatus(undefined, { ...yes, policy: TELEMETRY_POLICY - 1 }), { state: 'pending' });
  assert.deepEqual(telemetryStatus(undefined, optOut(yes, NOW)), { state: 'disabled', reason: 'user_opt_out' });
});

test('the answer is saved whole, owner-only; a no keeps the id for a later yes, and without the last answer it has none (#761)', async (t) => {
  const home = await tempDir(t, 'consent-');
  const { log, lines } = fakeLog();
  assert.equal(readChoice(home, log), undefined);
  const yes = optIn(undefined, NOW);
  writeChoice(home, yes);
  await assertMode(t, join(home, TELEMETRY_FILE), 0o600);
  assert.deepEqual(readChoice(home, log), yes);
  const no = optOut(yes, NOW);
  assert.deepEqual([no.choice, no.installId, no.salt], ['off', yes.installId, yes.salt]);
  assert.equal(optIn(no, NOW).installId, yes.installId);
  assert.deepEqual(optOut(undefined, NOW), { policy: TELEMETRY_POLICY, choice: 'off', changedAt: NOW });
  assert.deepEqual(lines, []);
});

test('a broken telemetry.json reads as unanswered, says so once and is left as it is (#761)', async (t) => {
  const home = await tempDir(t, 'consent-');
  for (const text of ['{', '[]', '{"choice":"on"}', JSON.stringify({ policy: 1, choice: 'on', changedAt: NOW }), JSON.stringify({ ...optIn(undefined, NOW), more: 1 })]) {
    await writeFile(join(home, TELEMETRY_FILE), text);
    const { log, lines } = fakeLog();
    assert.equal(readChoice(home, log), undefined, text);
    assert.deepEqual(lines, ['ERROR telemetry: telemetry.json not readable, nothing is sent']);
    assert.equal(await readFile(join(home, TELEMETRY_FILE), 'utf8'), text);
  }
});
