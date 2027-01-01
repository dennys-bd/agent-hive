import type { Config } from '../types.js';

/** The percent of the last 60 s stalled on memory that makes Linux's pressure high (#975): a first guess, to tune with real use. */
export const LINUX_STALL_LIMIT = 10;

export interface HealthOptions { linuxStallLimit: number }

/** What the sampler takes from the config, asked at every sample. #976 reads the limit from it; until then it is the constant. */
export const healthOptions = (_config: Config | undefined): HealthOptions => ({ linuxStallLimit: LINUX_STALL_LIMIT });
