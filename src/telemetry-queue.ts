// When telemetry sends (#761): one request at a time, every minute while events wait or at once at FULL of them, backing off while PostHog or the
// network is down. The store holds the queue; this only holds the request under way, whose id and events a retry repeats.
import { randomUUID } from 'node:crypto';
import type { Logger } from './log.js';
import { type Batch, type SendDeps, sendBatch, type SendOutcome } from './telemetry-send.js';
import type { TelemetryStore } from './telemetry-store.js';

export const SEND_EVERY_MS = 60_000;
export const FULL = 50;
export const BATCH_MAX = 100;
const HOUR_MS = 3_600_000;
const HTTP_UNAUTHORIZED = 401;
const HTTP_QUOTA = 402;

export interface QueueDeps { store: TelemetryStore; send: SendDeps; log: Pick<Logger, 'warn' | 'debug'>; onError(err: unknown): void }
export interface TelemetryQueue {
  added(): void; // an event was stored, or a start found some
  stop(): void; // at once: the timer and the request under way are gone
}

export function createTelemetryQueue({ store, send, log, onError }: QueueDeps): TelemetryQueue {
  let timer: NodeJS.Timeout | undefined;
  let request: AbortController | undefined;
  let batch: Batch | undefined; // the one to repeat
  let isHeld = false; // backing off or over the quota: a full queue does not send early
  let isRefused = false; // 401: the token is no good, so nothing goes until the next start

  const arm = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), ms);
    timer.unref(); // telemetry never keeps the daemon alive
  };
  const hold = (ms: number): void => {
    isHeld = true;
    arm(ms);
  };

  // What the answer changes: the rows, then when to send next
  const settle = (sentBatch: Batch, outcome: SendOutcome): void => {
    const uuids = sentBatch.events.map((e) => e.uuid);
    if (outcome.kind === 'retry') {
      batch = { ...sentBatch, attempt: sentBatch.attempt + 1 };
      log.warn(`telemetry: ${uuids.length} events not sent (${outcome.status ?? 'no answer'}), trying again`);
      hold(Math.min(SEND_EVERY_MS * 2 ** (sentBatch.attempt - 1), HOUR_MS));
      return;
    }
    if (outcome.kind === 'refused') {
      store.settle(uuids, 'rejected');
      log.warn(`telemetry: ${uuids.length} events refused (${outcome.status})`);
      isRefused = outcome.status === HTTP_UNAUTHORIZED;
      if (outcome.status === HTTP_QUOTA) hold(HOUR_MS);
    } else {
      store.settle(outcome.sent, 'sent');
      store.settle(outcome.rejected, 'rejected');
      store.settle(outcome.unconfirmed, 'unconfirmed');
      log.debug(`telemetry: ${outcome.sent.length} of ${uuids.length} events received`);
      if (outcome.retry.length > 0) hold(SEND_EVERY_MS);
    }
    added(); // what waits behind it, unless held above
  };

  const flush = async (): Promise<void> => {
    timer = undefined;
    isHeld = false;
    const controller = new AbortController();
    try {
      const waiting = store.pending(BATCH_MAX);
      // a retry repeats only what the store still holds: during a long outage its bounds may have deleted some, and nothing goes without its record
      const left = batch?.events.filter(({ uuid }) => waiting.some((event) => event.uuid === uuid)) ?? [];
      const current = batch !== undefined && left.length > 0 ? { ...batch, events: left } : { id: randomUUID(), events: waiting, attempt: 1 };
      batch = undefined;
      if (current.events.length === 0) return;
      request = controller;
      store.attempt(current.events.map((e) => e.uuid)); // before it leaves: a crash from here on finds an event that may have arrived
      const outcome = await sendBatch(send, current, controller.signal);
      if (controller.signal.aborted) return; // stopped meanwhile: the opt-out already settled the rows
      request = undefined;
      settle(current, outcome);
    } catch (err) {
      onError(err);
    }
  };

  const added = (): void => {
    if (isRefused || isHeld || request !== undefined) return;
    const waiting = store.pendingCount();
    if (waiting >= FULL) arm(0);
    else if (waiting > 0 && timer === undefined) arm(SEND_EVERY_MS);
  };

  return {
    added,
    stop: () => {
      clearTimeout(timer);
      request?.abort();
      timer = undefined;
      request = undefined;
      batch = undefined;
      isHeld = false;
    },
  };
}
