// The daemon's sampling thread (#975): it reads and answers, nothing else. The timer, the history, the pressure rule and the tables (#978) are the
// main thread's, so an end of this thread costs one sample. A child started here, or a read of /proc, never holds the main loop.
import { parentPort, workerData } from 'node:worker_threads';
import { machineIo, readMachine } from './read-machine.js';
import { processIo, readProcesses } from './read-processes.js';
import { type HealthAnswer, type HealthQuestion, TABLE_IDLE_MS } from './types.js';

const { home, tableIdleMs = TABLE_IDLE_MS } = workerData as { home: string; tableIdleMs?: number }; // tableIdleMs: a test's shorter limit
const machine = machineIo(home);
const processes = processIo(tableIdleMs);

async function answerTo(question: HealthQuestion): Promise<HealthAnswer> {
  if (question.kind === 'machine') return { kind: 'machine', reading: await readMachine(process.platform, machine) };
  return { kind: 'processes', table: await readProcesses(process.platform, processes, question.ptys, process.pid) };
}

parentPort?.on('message', (question: HealthQuestion) => {
  void answerTo(question).then((answer) => parentPort?.postMessage(answer));
});
