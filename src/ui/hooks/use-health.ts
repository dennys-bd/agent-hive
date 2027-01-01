// GET /health as the page reads it (#983): one poll shared by every reader, running only while somebody reads. A read that fails, or an
// answer that is not a snapshot, leaves no value: an old pressure would warn of a machine nobody is measuring any more.
import { useSyncExternalStore } from 'react';
import type { HealthSnapshot } from '../../health/types.js';
import { getJson } from '@/lib/api';

export const HEALTH_POLL_MS = 10_000;

let health: HealthSnapshot | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let isReading = false;
let generation = 0; // one per polling run: an answer from a run that ended is dropped
const listeners = new Set<() => void>();

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// Checks what readers dereference: a test's catch-all {"ok":true} must read as no health
const isSnapshot = (value: unknown): value is HealthSnapshot =>
  isObject(value) && isObject(value.machine) && isObject(value.daemon) && isObject(value.history)
  && Array.isArray(value.history.cpu) && Array.isArray(value.history.memory);

async function read(): Promise<void> {
  if (isReading) return; // a slow daemon never stacks requests
  isReading = true;
  const own = generation;
  // No log on a failure: it would repeat every HEALTH_POLL_MS while the daemon is down
  const answer = await getJson<unknown>('/health').catch(() => undefined);
  if (own !== generation) return;
  isReading = false;
  health = isSnapshot(answer) ? answer : undefined;
  for (const listener of listeners) listener();
}

function stop(): void {
  clearInterval(timer);
  generation += 1;
  isReading = false;
  health = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    void read();
    timer = setInterval(() => void read(), HEALTH_POLL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

const snapshot = (): HealthSnapshot | undefined => health;

export const useHealth = (): HealthSnapshot | undefined => useSyncExternalStore(subscribe, snapshot);
