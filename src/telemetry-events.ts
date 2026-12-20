// The closed list of what telemetry may send (#761): one strict schema and one explicit projection per fact, and nothing else has a way out. A new
// fact, or a new field of a listed one, sends nothing until it is written here. Pure: the install's salt and the common properties come in.
import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CLAUDE_VERSIONS } from './agents/claude-models.js';
import { PRICES } from './benchmark/prices.js';
import type { FactName, RecordInput } from './facts.js';
import { STAGE_NAME } from './flow-templates.js';
import { SPAWN_FAILURE_CODES } from './spawn-failure.js';
import { AGENT_IDS, MEMORY_KINDS } from './types.js';

/** The version of the list the user said yes to: raise it with any new event or field, and every opt-in reads as unanswered. */
export const TELEMETRY_POLICY = 1;

const OTHER = 'other';
const CUSTOM = 'custom';
const ID_CHARS = 16;
const HOUR_MS = 3_600_000;
const HASHED_ID = /^[0-9a-f]{16}$/;
const PUBLIC_MODELS: readonly string[] = [...new Set([...CLAUDE_VERSIONS.map(({ id }) => id), ...Object.keys(PRICES)])];
const DATED = /-\d{8}$/; // claude-sonnet-4-5-20250929: the date adds nothing the base id does not say
const OPENAI_MODEL = /^gpt-\d{1,2}(\.\d{1,2})?(-(codex|mini|max|nano|sol|terra))*$/;
const API_ERRORS = ['rate_limit', 'overloaded', 'server_error', 'unknown', OTHER] as const;
const STAGES = [...Object.values(STAGE_NAME), CUSTOM];

/** A model's public id; `other` for any name that could be a gateway's or an account's. */
export function publicModel(model: string): string {
  if (PUBLIC_MODELS.includes(model) || OPENAI_MODEL.test(model)) return model;
  const base = model.replace(DATED, '');
  return base !== model && PUBLIC_MODELS.includes(base) ? base : OTHER;
}

const count = z.number().int().nonnegative();
const tokens = z.strictObject({ input: count, output: count, cache_write: count, cache_read: count });
const models = z.array(z.string().refine((model) => model === publicModel(model)));
const agent = z.enum(AGENT_IDS).optional();
const hashed = z.string().regex(HASHED_ID).optional();

const COMMON = {
  app_version: z.string().regex(/^\d+\.\d+\.\d+[\w.+-]{0,40}$/), platform: z.enum(['aix', 'android', 'darwin', 'freebsd', 'haiku', 'linux', 'openbsd', 'sunos', 'win32', 'cygwin', 'netbsd']),
  arch: z.string().regex(/^\w{1,16}$/), os_release: z.string().regex(/^[\w.+~-]{1,100}$/), hive_session: z.uuid(), $geoip_disable: z.literal(true),
};
const CORRELATION = {
  task: hashed, activity: hashed, agent_session: hashed, attempt: count.optional(), run_kind: z.enum(['spawn', 'restart', 'continue', 'feedback']).optional(),
};
const TIMED = { duration_ms: count };
const VERDICT = { verdict: z.enum(['passed', 'failed']), ...TIMED };

type FactOf<E extends FactName> = Extract<RecordInput, { event: E }>;
interface Listed<E extends FactName> { fields: readonly string[]; schema: z.ZodType; project(fact: FactOf<E>): object }

// The projection's result is typed as the schema's input, so a renamed fact field or a new value of an enum fails tsc
function listed<E extends FactName, S extends z.ZodRawShape>(_event: E, shape: S, project: (fact: FactOf<E>) => z.input<z.ZodObject<S>>): Listed<E> {
  return { fields: Object.keys(shape), schema: z.strictObject({ ...COMMON, ...CORRELATION, ...shape }), project };
}

// The exact time beside the event's own timestamp would give back when the PR was opened, which names a public one
const wholeHours = (ms: number | undefined): number | undefined => (ms === undefined ? undefined : Math.floor(ms / HOUR_MS) * HOUR_MS);

const timed = ({ duration_ms }: { duration_ms: number }): { duration_ms: number } => ({ duration_ms });
const publicModels = (names: readonly string[]): string[] => [...new Set(names.map(publicModel))];
const sum = (counts: Record<string, number>): number => Object.values(counts).reduce((total, n) => total + n, 0);
const apiError = (error: string): (typeof API_ERRORS)[number] => API_ERRORS.find((known) => known === error) ?? OTHER;

const LIST: { readonly [E in FactName]?: Listed<E> } = {
  'stage.ended': listed(
    'stage.ended',
    {
      stage: z.enum(STAGES), ...TIMED, waited_ms: count, outcome: z.enum(['done', 'approval', 'stop', 'agent_stop', 'killed', 'failed', 'exit']), agent, models,
      tokens, subagent_tokens: tokens, tool_count: count,
    },
    (f) => ({
      stage: STAGES.find((name) => name === f.stage) ?? CUSTOM, duration_ms: f.duration_ms, waited_ms: f.waited_ms, outcome: f.outcome, agent: f.agent,
      models: publicModels(f.models), tokens: f.tokens, subagent_tokens: f.subagent_tokens, tool_count: sum(f.tool_counts),
    }),
  ),
  'free_session.ended': listed(
    'free_session.ended',
    { ...TIMED, agent, models: models.optional(), tokens: tokens.optional(), subagent_tokens: tokens.optional() },
    (f) => ({ duration_ms: f.duration_ms, agent: f.agent, models: f.models && publicModels(f.models), tokens: f.tokens, subagent_tokens: f.subagent_tokens }),
  ),
  'question.answered': listed(
    'question.answered', { kind: z.enum(['ask', 'elicitation']), outcome: z.enum(['answered', 'unresolved']), ...TIMED },
    (f) => ({ kind: f.kind, outcome: f.outcome, duration_ms: f.duration_ms }),
  ),
  'permission.answered': listed('permission.answered', { outcome: z.enum(['granted', 'denied', 'unresolved']), ...TIMED }, (f) => ({ outcome: f.outcome, duration_ms: f.duration_ms })),
  'run.takeover': listed('run.takeover', { outcome: z.enum(['ended', 'unresolved']), ...TIMED }, (f) => ({ outcome: f.outcome, duration_ms: f.duration_ms })),
  'approval.granted': listed('approval.granted', TIMED, timed),
  'approval.rejected': listed('approval.rejected', TIMED, timed),
  'approval.extended': listed('approval.extended', TIMED, timed),
  'approval.expired': listed('approval.expired', TIMED, timed),
  'ci.ended': listed('ci.ended', VERDICT, (f) => ({ verdict: f.verdict, duration_ms: f.duration_ms })),
  'evaluate.ended': listed('evaluate.ended', { ...VERDICT, verdict: z.enum(['passed', 'failed', 'broken']) }, (f) => ({ verdict: f.verdict, duration_ms: f.duration_ms })),
  'run.spawn_failed': listed('run.spawn_failed', { code: z.enum(SPAWN_FAILURE_CODES) }, (f) => ({ code: SPAWN_FAILURE_CODES.find((code) => code === f.code) ?? 'error' })),
  'run.api_error': listed(
    'run.api_error', { error: z.enum(API_ERRORS), action: z.enum(['backoff', 'stopped']), failure: count.optional(), wait_ms: count.optional() },
    (f) => ({ error: apiError(f.error), action: f.action, failure: f.failure, wait_ms: f.wait_ms }),
  ),
  'pr.opened': listed('pr.opened', {}, () => ({})),
  'pr.state': listed(
    'pr.state', { state: z.enum(['merged', 'closed']), since_opened_ms: count.optional(), since_stage_started_ms: count.optional() },
    (f) => ({ state: f.state, since_opened_ms: wholeHours(f.since_opened_ms), since_stage_started_ms: f.since_stage_started_ms }),
  ),
  'memory.changed': listed(
    'memory.changed',
    { action: z.enum(['added', 'edited', 'removed', 'restored']), kind: z.enum(MEMORY_KINDS), by: z.enum(['worker', 'user']), entries: count, used: count },
    (f) => ({ action: f.action, kind: f.kind, by: f.by, entries: f.entries, used: f.used }),
  ),
  'memory.recalled': listed('memory.recalled', { kind: z.enum(MEMORY_KINDS), uses: count }, (f) => ({ kind: f.kind, uses: f.uses })),
  'hive.booted': listed('hive.booted', TIMED, timed),
};

/** The list as the privacy policy must show it: each event's own fields, and the ones every event and every task's event carry. */
export const TELEMETRY_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(Object.entries(LIST).map(([event, { fields }]) => [event, fields]));
export const COMMON_FIELDS: readonly string[] = Object.keys(COMMON);
export const CORRELATION_FIELDS: readonly string[] = Object.keys(CORRELATION);

/** This install and this daemon: what every event carries, and the salt its ids are hashed with, which never leaves. */
export interface TelemetryContext { installId: string; salt: string; session: string; appVersion: string; platform: NodeJS.Platform; arch: string; osRelease: string }
/** One event as PostHog's capture takes it; `properties` holds only listed fields. */
export interface TelemetryEvent { event: string; uuid: string; distinct_id: string; timestamp: string; options: { process_person_profile: false }; properties: Record<string, unknown> }

// Hashed with the salt: an issue number alone can be enumerated, so a bare hash of it would name it
const hashOf = (salt: string, id: string | undefined): string | undefined =>
  id === undefined ? undefined : createHmac('sha256', salt).update(id).digest('hex').slice(0, ID_CHARS);

/** The event a fact becomes; undefined for a fact off the list or one whose values the schema refuses. */
export function telemetryEvent(record: RecordInput & { ts: string }, context: TelemetryContext): TelemetryEvent | undefined {
  // The list maps each name to its own fact, which an index by a union cannot say
  const entry = Object.hasOwn(LIST, record.event) ? (LIST[record.event] as Listed<FactName> | undefined) : undefined;
  if (entry === undefined) return undefined;
  const properties = entry.schema.safeParse({
    app_version: context.appVersion, platform: context.platform, arch: context.arch, os_release: context.osRelease, hive_session: context.session, $geoip_disable: true,
    task: hashOf(context.salt, record.task_id), activity: hashOf(context.salt, record.activity_id), agent_session: hashOf(context.salt, record.session_id),
    attempt: record.attempt, run_kind: record.run_kind, ...entry.project(record),
  });
  if (!properties.success) return undefined;
  return {
    event: record.event, uuid: randomUUID(), distinct_id: context.installId, timestamp: record.ts, options: { process_person_profile: false },
    properties: properties.data as Record<string, unknown>,
  };
}
