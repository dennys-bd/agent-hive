// The sampling thread as the sampler drives it (#975, #978): who starts it, what counts as its failure, and which answer is whose.
import { Worker } from 'node:worker_threads';
import type { HealthAnswer, MachineReading, Asked, ProcessTable } from './types.js';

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
  drop(): Promise<void>;
}

type Table = ProcessTable | undefined;

// The one table out at a time: a request waits for it, so whatever ends the thread ends it too
function pendingTable(): { isOut(): boolean; wait(): Promise<Table>; end(table?: ProcessTable): void } {
  let settle: ((table: Table) => void) | undefined;
  return {
    isOut: () => settle !== undefined,
    wait: () => new Promise((resolve) => { settle = resolve; }),
    end: (table) => {
      const waiting = settle;
      settle = undefined;
      waiting?.(table);
    },
  };
}

// One thread at a time. What a dropped one still sends, or the exit its own terminate causes, counts for nothing
export function createThread(start: () => HealthWorker | undefined, onReading: (reading: MachineReading) => void, onFailure: (why: string) => void): HealthThread {
  let worker: HealthWorker | undefined;
  let isWaiting = false; // for the machine alone: a cold PowerShell may take longer than a tick to answer a table
  const table = pendingTable();
  const drop = async (): Promise<void> => {
    const dropped = worker;
    worker = undefined;
    isWaiting = false;
    table.end();
    await dropped?.terminate();
  };
  const fail = (why: string): void => {
    void drop();
    onFailure(why);
  };
  const answered = (answer: HealthAnswer): void => {
    if (answer.kind === 'processes') return void table.end(answer.table);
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
  const askTable = ({ ptys, ended }: Asked): Promise<Table> => {
    if (worker === undefined || table.isOut()) return Promise.resolve(undefined);
    worker.postMessage({ kind: 'processes', ptys, ended });
    return table.wait();
  };
  return { ask, askTable, drop };
}
