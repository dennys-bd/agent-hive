import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import type { MachineReading } from '../src/health/types.js';
import { ONLY_WIN32_X64 } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const hasPsi = (): Promise<boolean> => readFile('/proc/pressure/memory', 'utf8').then(() => true, () => false);

async function startWorker(t: TestContext): Promise<{ ask: () => Promise<MachineReading>; end: () => Promise<number> }> {
  const worker = new Worker(new URL('../src/health/worker.js', import.meta.url), { workerData: { home: await tempDir(t, 'health-') } });
  t.after(async () => { await worker.terminate(); });
  const ask = async (): Promise<MachineReading> => {
    const answer = once(worker, 'message'); // it rejects when the worker emits an error
    worker.postMessage('machine');
    return ((await answer) as [MachineReading])[0];
  };
  return { ask, end: () => worker.terminate() };
}

test('the real worker reads this lane\'s own machine, once per message (#975)', async (t) => {
  const { ask } = await startWorker(t);
  const first = await ask();
  assert.ok((first.cores ?? 0) > 0, 'cores');
  assert.ok((first.rss ?? 0) > 0, 'rss');
  assert.ok((first.diskFree ?? 0) > 0, 'free disk');
  assert.ok(first.memory !== undefined && first.memory.used > 0 && first.memory.used < first.memory.total, `memory: ${JSON.stringify(first.memory)}`);
  assert.ok(first.swap !== undefined && first.swap.used <= first.swap.total, `swap: ${JSON.stringify(first.swap)}`);
  assert.equal(first.stalled !== undefined, await hasPsi(), 'the stall figure, where the kernel has PSI');
  const second = await ask();
  assert.ok((second.cpuTicks?.total ?? 0) >= (first.cpuTicks?.total ?? Number.POSITIVE_INFINITY), 'the ticks count since boot');
});

test('on Windows the worker reads the pressure, and so does the one that replaces it (#977)', { skip: ONLY_WIN32_X64 }, async (t) => {
  for (const which of ['first', 'second']) {
    const { ask, end } = await startWorker(t);
    const { pressure, swap } = await ask();
    assert.ok(pressure === 'normal' || pressure === 'high', `${which} worker's pressure: ${pressure}`);
    assert.ok(swap !== undefined, `${which} worker's swap`);
    await end();
  }
});
