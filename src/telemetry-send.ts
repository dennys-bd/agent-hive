// One request to PostHog's capture v1 (#761), over plain fetch: an SDK would queue on its own and add properties, and what is stored would no longer
// be what is sent. The stored payloads go into the body byte for byte.
import { z } from 'zod';
import type { StoredEvent } from './telemetry-store.js';

export const CAPTURE_URL = 'https://eu.i.posthog.com/i/v1/analytics/events';
const TIMEOUT_MS = 10_000;
const HTTP_OK = 200;
const RETRYABLE: readonly number[] = [404, 408, 429, 500, 502, 503, 504];

const ANSWER = z.object({ results: z.record(z.string(), z.object({ result: z.string() })) });

/** The events of one request and its id, both kept across its retries. */
export interface Batch { id: string; events: readonly StoredEvent[]; attempt: number }
export interface SendDeps { key: string; appVersion: string; fetch: typeof fetch; url?: string }
/** retry: ask again with the same batch. refused: final, with its status. results: what became of each uuid; one left out had no answer. */
export type SendOutcome =
  | { kind: 'retry'; status?: number }
  | { kind: 'refused'; status: number }
  | { kind: 'results'; sent: string[]; rejected: string[]; retry: string[]; unconfirmed: string[] };

const bodyOf = (events: readonly StoredEvent[]): string => `{"created_at":"${new Date().toISOString()}","batch":[${events.map((e) => e.payload).join(',')}]}`;

function headersOf({ key, appVersion }: SendDeps, { id, attempt }: Batch): Record<string, string> {
  return {
    authorization: `Bearer ${key}`, 'content-type': 'application/json', 'user-agent': `agent-hive/${appVersion}`, 'PostHog-Sdk-Info': `agent-hive/${appVersion}`,
    'PostHog-Request-Id': id, 'PostHog-Attempt': String(attempt), 'PostHog-Request-Timestamp': new Date().toISOString(),
  };
}

// A 200 whose body does not read says nothing of any event: each is unconfirmed, since it may have arrived
async function resultsOf(res: Response, events: readonly StoredEvent[]): Promise<SendOutcome> {
  const answer = ANSWER.safeParse(await res.json().catch(() => undefined));
  const results = answer.success ? answer.data.results : {};
  const withResult = (...wanted: (string | undefined)[]): string[] => events.map((e) => e.uuid).filter((uuid) => wanted.includes(results[uuid]?.result));
  const [sent, rejected, retry] = [withResult('ok', 'warning'), withResult('drop'), withResult('retry')];
  const known = [...sent, ...rejected, ...retry];
  return { kind: 'results', sent, rejected, retry, unconfirmed: events.map((e) => e.uuid).filter((uuid) => !known.includes(uuid)) };
}

/** Sends `batch` once. Never rejects: a network failure, a timeout and an abort all answer `retry`; the caller knows its own abort. */
export async function sendBatch(deps: SendDeps, batch: Batch, signal: AbortSignal): Promise<SendOutcome> {
  try {
    const res = await deps.fetch(deps.url ?? CAPTURE_URL, {
      method: 'POST', headers: headersOf(deps, batch), body: bodyOf(batch.events), signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      redirect: 'manual', // the token and the events go to this address or nowhere
    });
    if (res.status === HTTP_OK) return await resultsOf(res, batch.events);
    await res.body?.cancel();
    return RETRYABLE.includes(res.status) ? { kind: 'retry', status: res.status } : { kind: 'refused', status: res.status };
  } catch {
    return { kind: 'retry' };
  }
}
