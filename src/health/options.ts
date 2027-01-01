import { type Config, LINUX_STALL_LIMIT_DEFAULT } from '../types.js';

export interface HealthOptions { linuxStallLimit: number }

/** What the sampler takes from the config, asked at every sample, so a save counts at the next one (#976). No config: the Hive is in its settings form. */
export const healthOptions = (config: Config | undefined): HealthOptions => ({ linuxStallLimit: config?.linuxStallLimit ?? LINUX_STALL_LIMIT_DEFAULT });
