// What GET /health answers (#984): a Mac at rest, its history full and its reads working.
import type { HealthPoint, HealthSnapshot, MachineHealth } from '../../src/health/types.js';

export const MB = 1024 * 1024;
export const GB = 1024 * MB;
export const NOW = Date.parse('2027-01-01T12:00:00.000Z');
const EVERY = 10_000;
const PER_MINUTE = 6;

/** A point every 10 s over `minutes`, the last one at `end`. */
export const series = (minutes: number, valueAt: (i: number) => number = () => 0, end = NOW): HealthPoint[] =>
  Array.from({ length: minutes * PER_MINUTE + 1 }, (_, i) => ({ at: end - (minutes * PER_MINUTE - i) * EVERY, value: valueAt(i) }));

interface Over { machine?: Partial<MachineHealth>; daemon?: Partial<HealthSnapshot['daemon']>; history?: Partial<HealthSnapshot['history']>; notRunning?: HealthSnapshot['notRunning']; distros?: HealthSnapshot['distros'] }

export const healthOf = ({ machine, daemon, history, ...rest }: Over = {}): HealthSnapshot => ({
  machine: {
    platform: 'darwin', cores: 10, cpu: 62.4, memory: { used: 24.3 * GB, total: 32 * GB }, swap: { used: 0, total: 2 * GB }, diskFree: 412 * GB, pressure: 'normal', ...machine,
  },
  daemon: { pid: 48213, uptime: 2 * 86_400 + 6 * 3_600, rss: 186 * MB, eventLoop: { mean: 4.2, p99: 11.4 }, ...daemon },
  history: { cpu: series(30, () => 51), memory: series(30, () => 24 * GB), swap: series(30), ...history },
  ...rest,
});
