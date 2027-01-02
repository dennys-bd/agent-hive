// GET /health/processes as the page reads it (#984): the request itself takes the table, so only what is drawn in the monitor's sidebar reads it.
import type { ProcessesSnapshot } from '../../health/types.js';
import { createPoll, isObject } from '@/hooks/create-poll';

export const PROCESSES_POLL_MS = 5_000; // over the table's TABLE_TTL_MS, so each request gets a new one

const isTable = (value: unknown): value is ProcessesSnapshot => isObject(value) && Array.isArray(value.activities);

export const useHealthProcesses = createPoll('/health/processes', PROCESSES_POLL_MS, isTable);
