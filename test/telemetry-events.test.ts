import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Correlation, FactFields, FactName, RecordInput } from '../src/facts.js';
import { STAGE_NAME } from '../src/flow-templates.js';
import { COMMON_FIELDS, CORRELATION_FIELDS, publicModel, TELEMETRY_FIELDS, type TelemetryContext, telemetryEvent } from '../src/telemetry-events.js';
import { neverLeaves } from './fixtures/never-leaves.js';

const TS = '2026-12-19T12:00:00.000Z';
const MARK = Object.values(neverLeaves()).join(' '); // in every text a fact may carry
const contextOf = (salt = randomBytes(32).toString('hex')): TelemetryContext =>
  ({ installId: randomUUID(), salt, session: randomUUID(), appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', osRelease: '25.2.0' });
const CONTEXT = contextOf();
const TOKENS = { input: 1, output: 2, cache_write: 3, cache_read: 4 };
const USAGE = { tokens: TOKENS, subagent_tokens: TOKENS, models: [MARK], tokens_by_model: { [MARK]: TOKENS } };
const D = { duration_ms: 5 };

// Every fact there is, the marker in every text of it: a new fact fails tsc here until it has a sample
const FACTS: { [E in FactName]: FactFields[E] } = {
  'question.answered': { ...D, kind: 'ask', outcome: 'answered' }, 'permission.answered': { ...D, outcome: 'granted', tool: MARK }, 'run.takeover': { ...D, outcome: 'ended' },
  'approval.granted': D, 'approval.rejected': { ...D, chars: 9, sha256: MARK, start: true }, 'approval.extended': D, 'approval.expired': D, 'run.stopped': D, 'run.restarted': D,
  'free_session.ended': { ...D, worker: 1, agent: 'codex', ...USAGE }, 'terminal.ended': { ...D, command: MARK }, 'task.discovered': { source: MARK, source_created_at: MARK },
  'task.moved': { from: MARK, to: MARK, by: 'hand' }, 'task.closed': { reason: 'closed' }, 'task.deleted': { reason: 'hand' },
  'run.spawned': { worker: 1, model: MARK, memory_ids: [MARK], memory_chars: 1, workspace: MARK, lsp_servers: [MARK] }, 'run.started': { spawn_latency_ms: 1 },
  'run.spawn_failed': { code: MARK }, 'run.exited': D, 'run.api_error': { error: MARK, action: 'backoff', failure: 1, wait_ms: 2 }, 'stage.started': {},
  'stage.ended': { ...D, ...USAGE, agent: 'claude', outcome: 'done', waited_ms: 3, tool_counts: { [MARK]: 2, Bash: 4 } },
  'mcp.call': { tool: MARK, outcome: 'ok', latency_ms: 1, result_keys: [MARK] }, 'memory.changed': { action: 'added', kind: 'fact', by: 'worker', id: MARK, entries: 2, used: 30, workspace: MARK },
  'memory.recalled': { id: MARK, kind: 'avoid', uses: 4, workspace: MARK }, 'pr.opened': { pr: 987654 }, 'pr.state': { pr: 987654, state: 'merged', since_opened_ms: 6, since_stage_started_ms: 7 },
  'pr.commit': { pr: 987654, sha: MARK, committed_at: MARK }, 'pr.commits': { pr: 987654, count: 1 }, 'pr.checks': { pr: 987654, sha: MARK, check_run_id: 1, name: MARK, conclusion: MARK },
  'ci.ended': { ...D, verdict: 'passed' }, 'ci.fallback': {}, 'evaluate.ended': { ...D, verdict: 'broken' }, 'workers.changed': { active: 1, max: 2 },
  'signal.changed': { from: 'green', to: 'red', rule: MARK }, 'source.action': { action: MARK, outcome: 'ok', latency_ms: 1 }, 'source.polled': { ...D, source: MARK, items: 1 },
  'source.poll_failed': { source: MARK }, 'worktree.step': { ...D, phase: 'setup', index: 0, kind: 'RUN', outcome: 'ok' }, 'http.error': { route: MARK, status: 500 },
  'ui.action': { route: MARK, method: 'POST' }, 'hive.booted': D, 'hive.quit': { reason: MARK }, 'hive.crash_recovered': { workers: 1 },
};
const NAMES = Object.keys(FACTS) as FactName[];
const TASK: Correlation = { task_id: MARK, task: MARK, activity_id: MARK, stage: MARK, session_id: MARK, attempt: 2, run_kind: 'spawn' };
const factOf = <E extends FactName>(event: E, over: object = {}): RecordInput & { ts: string } =>
  ({ event, level: 'info', ts: TS, ...TASK, ...FACTS[event], ...over }) as unknown as RecordInput & { ts: string };
const sent = (event: FactName, over: object = {}, context = CONTEXT): Record<string, unknown> =>
  (JSON.parse(JSON.stringify(telemetryEvent(factOf(event, over), context)?.properties ?? {})) as Record<string, unknown>);

test('no fact, with a secret in every one of its texts, yields a payload that holds one (#761)', () => {
  for (const name of NAMES) {
    const payload = JSON.stringify(telemetryEvent(factOf(name), CONTEXT) ?? '');
    for (const secret of [MARK, ...Object.values(neverLeaves()).filter((s) => !s.startsWith('ghp_')), 'ghp_', '987654', CONTEXT.salt]) assert.ok(!payload.includes(secret), `${name} leaks ${secret}`);
  }
});

test('a listed event carries exactly its listed fields beside the common ones; a fact off the list yields nothing (#761)', () => {
  assert.deepEqual(NAMES.filter((name) => telemetryEvent(factOf(name), CONTEXT) !== undefined).sort(), Object.keys(TELEMETRY_FIELDS).sort());
  for (const [name, fields] of Object.entries(TELEMETRY_FIELDS)) {
    assert.deepEqual(Object.keys(sent(name as FactName)).sort(), [...COMMON_FIELDS, ...CORRELATION_FIELDS, ...fields].sort(), name);
  }
  assert.equal(telemetryEvent({ ...factOf('pr.opened'), event: 'toString' } as unknown as RecordInput & { ts: string }, CONTEXT), undefined);
});

test('an event is PostHog\'s shape, with no person profile, and its own uuid (#761)', () => {
  const [a, b] = [telemetryEvent(factOf('hive.booted'), CONTEXT), telemetryEvent(factOf('hive.booted'), CONTEXT)];
  assert.ok(a !== undefined && b !== undefined);
  assert.deepEqual(Object.keys(a), ['event', 'uuid', 'distinct_id', 'timestamp', 'options', 'properties']);
  assert.deepEqual([a.event, a.distinct_id, a.timestamp, a.options], ['hive.booted', CONTEXT.installId, TS, { process_person_profile: false }]);
  assert.notEqual(a.uuid, b.uuid);
});

test('a value the schema refuses drops the whole event (#761)', () => {
  assert.equal(telemetryEvent(factOf('hive.booted', { duration_ms: -1 }), CONTEXT), undefined);
  assert.equal(telemetryEvent(factOf('ci.ended', { verdict: MARK }), CONTEXT), undefined);
  assert.equal(telemetryEvent(factOf('stage.ended', { agent: MARK }), CONTEXT), undefined);
  assert.equal(telemetryEvent(factOf('hive.booted'), { ...CONTEXT, osRelease: 'my host' }), undefined);
});

test('models, stages, API errors and spawn codes leave only as public names (#761)', () => {
  const models = { 'claude-opus-5-5': 'claude-opus-5-5', 'claude-sonnet-4-5-20250929': 'claude-sonnet-4-5', 'gpt-5.6-terra': 'gpt-5.6-terra', 'gpt-5-codex': 'gpt-5-codex', 'gpt-5-acme': 'other', 'acme/claude-opus-5-5': 'other', 'acme-20250929': 'other' };
  for (const [model, shown] of Object.entries(models)) assert.equal(publicModel(model), shown, model);
  assert.deepEqual(sent('stage.ended', { models: ['acme-a', 'claude-opus-5-5', 'acme-b'] }).models, ['other', 'claude-opus-5-5']);
  for (const name of Object.values(STAGE_NAME)) assert.equal(sent('stage.ended', { stage: name }).stage, name);
  assert.equal(sent('stage.ended', { stage: 'Spec Acme' }).stage, 'custom');
  assert.equal(sent('stage.ended').tool_count, 6);
  assert.deepEqual([sent('run.api_error', { error: 'overloaded' }).error, sent('run.api_error').error], ['overloaded', 'other']);
  assert.deepEqual([sent('run.spawn_failed', { code: 'git_failed' }).code, sent('run.spawn_failed').code], ['git_failed', 'error']);
});

test('how long a pull request was open leaves in whole hours, so no event gives back when it was opened (#761)', () => {
  assert.equal(sent('pr.state', { since_opened_ms: 3 * 3_600_000 + 1_234_567 }).since_opened_ms, 3 * 3_600_000);
  assert.equal(sent('pr.state').since_opened_ms, 0);
  assert.ok(!('since_opened_ms' in sent('pr.state', { since_opened_ms: undefined })));
});

test('one task hashes alike in one install and differently under another salt (#761)', () => {
  const one = sent('pr.opened', { task_id: 'board:1' });
  assert.match(String(one.task), /^[0-9a-f]{16}$/);
  assert.equal(sent('pr.state', { task_id: 'board:1' }).task, one.task);
  assert.notEqual(sent('pr.opened', { task_id: 'board:2' }).task, one.task);
  assert.notEqual(sent('pr.opened', { task_id: 'board:1' }, contextOf()).task, one.task);
});
