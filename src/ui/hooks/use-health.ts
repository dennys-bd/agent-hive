// GET /health as the page reads it (#983): the rail's dot reads it from every view, the monitor's sidebar while it is drawn.
import type { HealthSnapshot } from '../../health/types.js';
import { createPoll, isObject } from '@/hooks/create-poll';

export const HEALTH_POLL_MS = 10_000;

// history.swap (#984) is not asked for: an answer without it is still a snapshot
const isSnapshot = (value: unknown): value is HealthSnapshot =>
  isObject(value) && isObject(value.machine) && isObject(value.daemon) && isObject(value.history)
  && Array.isArray(value.history.cpu) && Array.isArray(value.history.memory);

export const useHealth = createPoll('/health', HEALTH_POLL_MS, isSnapshot);
