import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import type { MachineReading } from '../src/health/types.js';
import { tempDir } from './temp-dir.js';

const hasPsi = (): Promise<boolean> => readFile('/proc/pressure/memory', 'utf8').then(() => true, () => false);

test('the real worker reads this lane\'s own machine, once per message (#975)', async (t) => {
  const worker = new Worker(new URL('../src/health/worker.js', import.meta.url), { workerData: { home: await tempDir(t, 'health-') } });
  t.after(async () => { await worker.terminate(); });
  const ask = async (): Promise<MachineReading> => {
    const answer = once(worker, 'message'); // it rejects when the worker emits an error
    worker.postMessage('machine');
    return ((await answer) as [MachineReading])[0];
  };
  const first = await ask();
  assert.ok((first.cores ?? 0) > 0, 'cores');
  assert.ok((first.rss ?? 0) > 0, 'rss');
  assert.ok((first.diskFree ?? 0) > 0, 'free disk');
  assert.ok(first.memory !== undefined && first.memory.used > 0 && first.memory.used < first.memory.total, `memory: ${JSON.stringify(first.memory)}`);
  assert.equal(first.swap !== undefined, process.platform !== 'win32', 'swap: Windows has none until #977');
  assert.equal(first.stalled !== undefined, await hasPsi(), 'the stall figure, where the kernel has PSI');
  const second = await ask();
  assert.ok((second.cpuTicks?.total ?? 0) >= (first.cpuTicks?.total ?? Number.POSITIVE_INFINITY), 'the ticks count since boot');
});
