import { Worker } from 'node:worker_threads';
import type { Logger } from '../log.js';
import { createLoopStats, type LoopStats } from './daemon-stats.js';
import { append } from './history.js';
import { linuxPressure } from './machine-linux.js';
import type { HealthOptions } from './options.js';
import type { CpuTicks, EventLoopDelay, HealthPoint, HealthSnapshot, MachineHealth, MachineReading } from './types.js';

const SAMPLE_MS = 10_000;
const MS_PER_SECOND = 1000;
const PERCENT = 100;

/** The part of a thread the sampler uses; a test hands an emitter. */
export type HealthWorker = Pick<Worker, 'postMessage' | 'on' | 'unref' | 'terminate'>;
export type StartHealthWorker = (home: string) => HealthWorker;

/** The real thread. run.ts injects it, so no test starts one by booting a Hive. */
export const startHealthWorker: StartHealthWorker = (home) => new Worker(new URL('./worker.js', import.meta.url), { workerData: { home } });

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

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// error is always listened to: a thread's error with no listener would end the daemon. unref last: a message listener refs the thread again
function attach(worker: HealthWorker, onReading: (reading: MachineReading) => void, onEnd: (why: string) => void): void {
  worker.on('message', onReading);
  worker.on('error', (err: unknown) => onEnd(messageOf(err)));
  worker.on('exit', (code: number) => onEnd(`it exited (${code})`));
  worker.unref();
}

interface Thread {
  ask(): void;
  drop(): Promise<void>;
}

// One thread at a time. What a dropped one still sends, or the exit its own terminate causes, counts for nothing
function createThread(start: () => HealthWorker | undefined, onReading: (reading: MachineReading) => void, onFailure: (why: string) => void): Thread {
  let worker: HealthWorker | undefined;
  let isWaiting = false; // for the answer to the last question
  const drop = async (): Promise<void> => {
    const dropped = worker;
    worker = undefined;
    isWaiting = false;
    await dropped?.terminate();
  };
  const fail = (why: string): void => {
    void drop();
    onFailure(why);
  };
  const connect = (): HealthWorker | undefined => {
    try {
      const started = start();
      if (started === undefined) return undefined;
      attach(started, (reading) => {
        if (worker !== started) return;
        isWaiting = false;
        onReading(reading);
      }, (why) => { if (worker === started) fail(why); });
      return started;
    } catch (err) {
      fail(messageOf(err));
      return undefined;
    }
  };
  const ask = (): void => {
    if (isWaiting) fail(`no answer in ${SAMPLE_MS / MS_PER_SECOND} s`);
    worker ??= connect();
    if (worker === undefined) return; // the next tick tries again
    isWaiting = true;
    worker.postMessage('machine');
  };
  return { ask, drop };
}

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
