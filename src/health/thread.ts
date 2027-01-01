// The sampling thread as the sampler drives it (#975, #978): who starts it, what counts as its failure, and which answer is whose.
import { Worker } from 'node:worker_threads';
import { type Asked, END_TIMEOUT_MS, type EndOutcome, type EndTarget, type HealthAnswer, type MachineReading, type ProcessTable } from './types.js';

export const SAMPLE_MS = 10_000;
const MS_PER_SECOND = 1000;

/** The part of a thread the sampler uses; a test hands an emitter. */
export type HealthWorker = Pick<Worker, 'postMessage' | 'on' | 'unref' | 'terminate'>;
export type StartHealthWorker = (home: string) => HealthWorker;

/** The real thread. run.ts injects it, so no test starts one by booting a Hive. */
export const startHealthWorker: StartHealthWorker = (home) => new Worker(new URL('./worker.js', import.meta.url), { workerData: { home } });

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// error is always listened to: a thread's error with no listener would end the daemon. unref last: a message listener refs the thread again
function attach(worker: HealthWorker, onAnswer: (answer: HealthAnswer) => void, onEnd: (why: string) => void): void {
  worker.on('message', onAnswer);
  worker.on('error', (err: unknown) => onEnd(messageOf(err)));
  worker.on('exit', (code: number) => onEnd(`it exited (${code})`));
  worker.unref();
}

export interface HealthThread {
  ask(): void; // for the machine: an answer that did not come by the next ask is a failure
  askTable(asked: Asked): Promise<ProcessTable | undefined>; // undefined: no thread, a failed read, or a table already asked for
  end(target: EndTarget, asked: Asked): Promise<EndOutcome>; // #981: failed with no thread, one that ends meanwhile, no answer in time, or an end still out
  drop(): Promise<void>;
}

type Table = ProcessTable | undefined;

// The one answer out at a time: a request waits for it, so whatever ends the thread ends it too
interface Pending<T> { isOut(): boolean; wait(): Promise<T>; end(value: T): void }
function pending<T>(): Pending<T> {
  let settle: ((value: T) => void) | undefined;
  return {
    isOut: () => settle !== undefined,
    wait: () => new Promise((resolve) => { settle = resolve; }),
    end: (value) => {
      const waiting = settle;
      settle = undefined;
      waiting?.(value);
    },
  };
}

// The table (#978) and the end (#981), one of each out at a time, asked of the thread that is up
function createRequests(current: () => HealthWorker | undefined): Pick<HealthThread, 'askTable' | 'end'> & { answered(answer: Exclude<HealthAnswer, { kind: 'machine' }>): void; drop(): void } {
  const table = pending<Table>();
  const ending = pending<EndOutcome>();
  let isEnding = false; // until the thread answers: an end that timed out is still owed, and its late answer is not the next one's
  const ended = (outcome: EndOutcome): void => {
    isEnding = false;
    ending.end(outcome);
  };
  return {
    askTable: ({ ptys, ended: left }) => {
      const worker = current();
      if (worker === undefined || table.isOut()) return Promise.resolve(undefined);
      worker.postMessage({ kind: 'processes', ptys, ended: left });
      return table.wait();
    },
    end: (target, { ptys, ended: left }) => {
      const worker = current();
      if (worker === undefined || isEnding) return Promise.resolve('failed');
      isEnding = true;
      worker.postMessage({ kind: 'end', target, ptys, ended: left });
      const timer = setTimeout(() => ending.end('failed'), END_TIMEOUT_MS); // whoever asked is answered in time, whatever the thread does
      return ending.wait().finally(() => clearTimeout(timer));
    },
    answered: (answer) => (answer.kind === 'end' ? ended(answer.outcome) : table.end(answer.table)),
    drop: () => {
      table.end(undefined);
      ended('failed');
    },
  };
}

// One thread at a time. What a dropped one still sends, or the exit its own terminate causes, counts for nothing
export function createThread(start: () => HealthWorker | undefined, onReading: (reading: MachineReading) => void, onFailure: (why: string) => void): HealthThread {
  let worker: HealthWorker | undefined;
  let isWaiting = false; // for the machine alone: a cold PowerShell may take longer than a tick to answer a table
  const requests = createRequests(() => worker);
  const drop = async (): Promise<void> => {
    const dropped = worker;
    worker = undefined;
    isWaiting = false;
    requests.drop();
    await dropped?.terminate();
  };
  const fail = (why: string): void => {
    void drop();
    onFailure(why);
  };
  const answered = (answer: HealthAnswer): void => {
    if (answer.kind !== 'machine') return void requests.answered(answer);
    isWaiting = false;
    onReading(answer.reading);
  };
  const connect = (): HealthWorker | undefined => {
    try {
      const started = start();
      if (started === undefined) return undefined;
      attach(started, (answer) => { if (worker === started) answered(answer); }, (why) => { if (worker === started) fail(why); });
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
    worker.postMessage({ kind: 'machine' });
  };
  return { ask, askTable: requests.askTable, end: requests.end, drop };
}
