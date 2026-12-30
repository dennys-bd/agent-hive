import { type IntervalHistogram, monitorEventLoopDelay } from 'node:perf_hooks';
import type { EventLoopDelay } from './types.js';

const RESOLUTION_MS = 20;
const NS_PER_MS = 1e6;
const P99 = 99;

export type LoopHistogram = Pick<IntervalHistogram, 'count' | 'mean' | 'percentile' | 'reset' | 'enable' | 'disable'>;

export interface LoopStats {
  take(): EventLoopDelay | undefined; // the window since the last take; undefined when nothing was measured
  stop(): void;
}

// Node counts the monitor's own interval in every value: an idle loop reads about 20 ms, not 0
const delayOf = (ns: number): number => Math.max(0, ns / NS_PER_MS - RESOLUTION_MS);

/** The main loop's delay (#975). It has to run on the thread it measures, so it is the one read the worker cannot do. */
export function createLoopStats(histogram: LoopHistogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS })): LoopStats {
  histogram.enable();
  return {
    take: () => {
      if (histogram.count === 0) return undefined; // the mean of nothing is NaN
      const delay = { mean: delayOf(histogram.mean), p99: delayOf(histogram.percentile(P99)) };
      histogram.reset();
      return delay;
    },
    stop: () => { histogram.disable(); },
  };
}
