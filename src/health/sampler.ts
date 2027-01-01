import type { Logger } from '../log.js';
import { createLoopStats, type LoopStats } from './daemon-stats.js';
import { append } from './history.js';
import { linuxPressure } from './machine-linux.js';
import type { HealthOptions } from './options.js';
import type { CpuTicks, EventLoopDelay, HealthPoint, HealthSnapshot, MachineHealth, MachineReading } from './types.js';
import { createThread, SAMPLE_MS, type StartHealthWorker } from './thread.js';

export { type HealthWorker, type StartHealthWorker, startHealthWorker } from './thread.js';

const PERCENT = 100;

export interface SamplerDeps {
  home: string; // the free disk is its volume's
  platform: NodeJS.Platform;
  startWorker: StartHealthWorker | undefined; // absent: nothing is sampled
  options(): HealthOptions;
  loopStats?: () => LoopStats; // a test's; absent: the real monitor of this thread's loop
  log: Pick<Logger, 'info' | 'warn'>;
  now(): number;
}

export interface Sampler {
  start(): void;
  stop(): Promise<void>;
  snapshot(): HealthSnapshot; // from memory: a request never causes a read
}

/** What the samples so far leave: the last one's figures, its ticks for the next difference, and the history. */
interface Samples {
  machine: Omit<MachineHealth, 'platform'>;
  rss?: number;
  ticks?: CpuTicks;
  history: { cpu: HealthPoint[]; memory: HealthPoint[] };
}
const NO_SAMPLES: Samples = { machine: {}, history: { cpu: [], memory: [] } };

// The first reading has nothing to differ from: the average since boot would be a wrong number for "now"
function cpuBetween(before: CpuTicks | undefined, after: CpuTicks | undefined): number | undefined {
  if (before === undefined || after === undefined || after.total <= before.total) return undefined;
  const share = (after.busy - before.busy) / (after.total - before.total);
  return Math.min(1, Math.max(0, share)) * PERCENT;
}

const withPoint = (points: HealthPoint[], at: number, value: number | undefined): HealthPoint[] => (value === undefined ? points : append(points, { at, value }));

function withReading(before: Samples, reading: MachineReading, at: number, { linuxStallLimit }: HealthOptions): Samples {
  const { cores, memory, swap, diskFree, rss, cpuTicks } = reading;
  const cpu = cpuBetween(before.ticks, cpuTicks);
  return {
    machine: { cores, cpu, memory, swap, diskFree, pressure: reading.pressure ?? linuxPressure(reading.stalled, linuxStallLimit) },
    rss, ticks: cpuTicks ?? before.ticks,
    history: { cpu: withPoint(before.history.cpu, at, cpu), memory: withPoint(before.history.memory, at, memory?.used) },
  };
}

// An old pressure must not stay on screen as the machine's now; what already happened stays true
const withoutReading = ({ ticks, history }: Samples): Samples => ({ machine: {}, ticks, history });

/** The daemon's health (#975): asks the thread for a reading every 10 s and keeps what comes of it, in this process's memory only. */
export function createSampler({ home, platform, startWorker, options, loopStats = createLoopStats, log, now }: SamplerDeps): Sampler {
  let samples = NO_SAMPLES;
  let eventLoop: EventLoopDelay | undefined;
  let loop: LoopStats | undefined;
  let timer: NodeJS.Timeout | undefined;
  let isFailing = false; // logged once, until an answer comes
  const thread = createThread(() => startWorker?.(home), (reading) => {
    samples = withReading(samples, reading, now(), options());
    if (isFailing) log.info('health: the sampling thread answers again');
    isFailing = false;
  }, (why) => {
    samples = withoutReading(samples);
    if (!isFailing) log.warn(`health: the sampling thread failed: ${why}`);
    isFailing = true;
  });
  return {
    start: () => {
      if (startWorker === undefined || timer !== undefined) return;
      loop = loopStats();
      thread.ask();
      timer = setInterval(() => {
        eventLoop = loop?.take();
        thread.ask();
      }, SAMPLE_MS);
      timer.unref(); // health never keeps the daemon alive
    },
    stop: async () => {
      clearInterval(timer);
      timer = undefined;
      loop?.stop();
      await thread.drop();
    },
    snapshot: () => ({
      machine: { platform, ...samples.machine },
      daemon: { pid: process.pid, uptime: process.uptime(), rss: samples.rss, eventLoop },
      history: samples.history,
    }),
  };
}
