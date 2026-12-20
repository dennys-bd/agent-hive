import { type DaemonAddress, recordedDaemon } from '../daemon.js';
import { SECRET_HEADER } from '../secret.js';
import { SIGNALS } from '../orchestrator.js';
import { isJsonObject, isRule } from '../state-guards.js';
import { HIVE_SOURCE } from '../tasks.js';
import { sseFrames } from '../tray-signal.js';
import type { DecompositionHive, Signal, UsageLimits } from '../types.js';
import { RefusedError } from './auto-approve.js';
import { interventionsOf, RUN_ROUTE } from './metrics.js';
import type { HeldLimits, Snapshot, WatchClient } from './watcher.js';

const UI_HEADER = 'x-hive-ui'; // mirrors server.ts's UI_HEADER, which pulls Express in
const REQUEST_TIMEOUT_MS = 10_000;
// #1090: a decomposition's POST answers once every task of the tree is written and the file delivered. ponytail: a write longer than this
// is taken for no answer and pressed again on the next read; the server, still writing, answers 409, a refusal, and the round ends in
// error. Raise it, or read the 409 as "still writing", if a run's tree ever takes longer
const WRITE_TIMEOUT_MS = 120_000;

// #1090: a refusal names the route and quotes the route's own JSON error, which a round's reason carries; a body without one adds nothing
// The reason is stored in the run and shown in the report: one line, cut short, whatever text the route echoes (a stderr, a path)
const ERROR_MAX = 300;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROLS = /[\u0000-\u001f\u007f]+/g;

async function refusal(res: Response, shown: string): Promise<RefusedError> {
  const body: unknown = await res.json().catch(async () => {
    await res.body?.cancel().catch(() => undefined); // a body that is no JSON is not left open
    return undefined;
  });
  const error = isJsonObject(body) && typeof body.error === 'string' ? `: ${body.error.replace(CONTROLS, ' ').slice(0, ERROR_MAX)}` : '';
  return new RefusedError(`${shown}: HTTP ${res.status}${error}`);
}

export interface DaemonClient extends WatchClient {
  payload(): Promise<Record<string, unknown>>;
  sleepRuns(ptyIds: readonly string[]): Promise<void>; // #472: one activity's live runs, as POST /ptys/sleep wants them
  continueActivity(activityId: string): Promise<void>; // #472: POST /activities/:id/continue, resuming a stage's session a sleep stopped
  deleteActivity(activityId: string): Promise<void>; // #1110: the forced delete activity, as the ⋯ menu's force popup posts it, for an experiment's cleanup
}
export interface ClientDeps { address?: (home: string) => DaemonAddress | undefined; fetch?: typeof fetch }

// A SyntaxError quotes a snippet of its input, and the frame is the whole State: the watcher logs this message, so it names nothing of it
function parsedFrame(frame: string): Record<string, unknown> {
  try {
    return JSON.parse(frame) as Record<string, unknown>;
  } catch {
    throw new Error('GET /events: the first frame does not parse');
  }
}

// The first /events frame is the whole State (server.ts writes it on connect); the stream is cancelled once read
async function firstFrame(res: Response): Promise<Record<string, unknown>> {
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`GET /events: HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error('GET /events: the stream ended before a frame');
      const { frames, rest } = sseFrames(buffer + decoder.decode(value, { stream: true }));
      if (frames.length > 0) return parsedFrame(frames[0]);
      buffer = rest;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

// #1151: server.ts adds the rule floor to the first frame; a payload without it, or a malformed one, only means no hold is ever seen
function limitsOf(value: unknown): HeldLimits | undefined {
  if (!isJsonObject(value) || !isJsonObject(value.floor) || !Array.isArray(value.signalRules) || !Array.isArray(value.capRules)) return undefined;
  const { signal, maxWorkers } = value.floor;
  if (!SIGNALS.includes(signal as Signal) || (maxWorkers !== undefined && !Number.isFinite(maxWorkers))) return undefined;
  // only well-formed rules: heldBy is stored and the card reads it as a rule
  return { floor: value.floor as unknown as UsageLimits, signalRules: value.signalRules.filter(isRule), capRules: value.capRules.filter(isRule) };
}

// #629: a task's work (slug, error, stopped, usage, result) lives on the activities and their records, so the snapshot carries all four lists; its stages say what an approval does (#1240)
function snapshotOf(payload: Record<string, unknown>): Snapshot {
  const { tasks, stages, workers, activities, activityRecords, slept } = payload as Partial<Snapshot>;
  if (!Array.isArray(tasks) || !Array.isArray(workers) || !Array.isArray(activities) || !Array.isArray(activityRecords)) throw new Error('GET /events: the daemon is not configured');
  const effective = limitsOf(payload.effective);
  return { tasks, stages: Array.isArray(stages) ? stages : [], workers, activities, activityRecords, ...(Array.isArray(slept) ? { slept } : {}), ...(effective === undefined ? {} : { effective }) };
}

/** One home's daemon over HTTP, at that home's port and secret: the two daemons of a pair never mix. No message carries the secret. */
export function createDaemonClient(home: string, deps: ClientDeps = {}): DaemonClient {
  const fetchFn = deps.fetch ?? fetch;
  const target = (): DaemonAddress => {
    const address = (deps.address ?? recordedDaemon)(home);
    if (!address) throw new Error('the daemon of this home is not running');
    return address;
  };
  const payload = async (): Promise<Record<string, unknown>> => {
    const { port, secret } = target();
    return firstFrame(await fetchFn(`http://127.0.0.1:${port}/events`, { headers: { [SECRET_HEADER]: secret }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error' }));
  };
  const read = async (path: string): Promise<unknown> => {
    const { port, secret } = target();
    const res = await fetchFn(`http://127.0.0.1:${port}${path}`, { headers: { [SECRET_HEADER]: secret }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) throw await refusal(res, `GET ${path}`);
    return res.json();
  };
  // `shown` names the route in an error without the encoding; neither carries the secret
  const post = async (path: string, shown: string, body: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<void> => {
    const { port, secret } = target();
    const res = await fetchFn(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { [SECRET_HEADER]: secret, [UI_HEADER]: '1', 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    if (!res.ok) throw await refusal(res, `POST ${shown}`);
    await res.body?.cancel();
  };
  return {
    payload,
    state: async () => snapshotOf(await payload()),
    setAuto: (itemId) => post(`/tasks/${encodeURIComponent(itemId)}/auto`, `/tasks/${itemId}/auto`, { auto: true }),
    setGreen: () => post('/signal', '/signal', { signal: 'green' }),
    // #472: a run daemon's own sleep all and Continue (server-runs.ts), with the run's secret: the run-mode recorder counts only the viewer's cookie
    sleepRuns: (ptyIds) => post('/ptys/sleep', '/ptys/sleep', { ptyIds: [...ptyIds] }),
    continueActivity: (activityId) => post(`/activities/${encodeURIComponent(activityId)}/continue`, `/activities/${activityId}/continue`, {}),
    // #1110: forced, so a worktree or a branch already gone is nothing; the teardown and git may take a while, as a decomposition's write
    deleteActivity: (activityId) => post(`/activities/${encodeURIComponent(activityId)}/delete`, `/activities/${activityId}/delete`, { force: true }, WRITE_TIMEOUT_MS),
    // #1090: a gate's press, with the run's secret as every other write: the run-mode recorder counts only the viewer's cookie
    approve: (activityId) => post(`/activities/${encodeURIComponent(activityId)}/approve`, `/activities/${activityId}/approve`, {}),
    decompositionPreview: async (activityId) => {
      const body = await read(`/activities/${encodeURIComponent(activityId)}/decomposition`);
      return isJsonObject(body) && isJsonObject(body.hive) && Array.isArray(body.hive.entries) ? (body.hive as unknown as DecompositionHive) : undefined;
    },
    writeDecomposition: (activityId, entry) =>
      post(`/activities/${encodeURIComponent(activityId)}/decomposition`, `/activities/${activityId}/decomposition`, { source: HIVE_SOURCE, entry }, WRITE_TIMEOUT_MS),
    // The secret's header: the main Hive's read is no intervention (#475)
    interventions: async () => {
      const body = await read(RUN_ROUTE);
      if (!isJsonObject(body) || !Array.isArray(body.interventions)) throw new Error(`GET ${RUN_ROUTE}: no interventions list`);
      return interventionsOf(body.interventions);
    },
  };
}
