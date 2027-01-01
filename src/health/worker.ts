// The daemon's sampling thread (#975): it reads and answers, nothing else. The timer, the history, the pressure rule and the tables (#978) are the
// main thread's, so an end of this thread costs one sample. A child started here, or a read of /proc, never holds the main loop.
import { parentPort, workerData } from 'node:worker_threads';
import { machineIo, readMachine } from './read-machine.js';
import { processIo, readProcesses } from './read-processes.js';
import { endIo } from './end-io.js';
import { endProcess } from './end-process.js';
import { type Asked, END_TIMEOUT_MS, type EndTarget, type HealthAnswer, type HealthQuestion, type ProcessTable, TABLE_IDLE_MS } from './types.js';

const { home, tableIdleMs = TABLE_IDLE_MS } = workerData as { home: string; tableIdleMs?: number }; // tableIdleMs: a test's shorter limit
const machine = machineIo(home);
const processes = processIo(tableIdleMs);

// One table at a time, an end's included (#981): the PowerShell takes one question at a time
let last: Promise<unknown> = Promise.resolve();
function readTable(asked: Asked): Promise<ProcessTable | undefined> {
  const next = last.then(() => readProcesses(process.platform, processes, asked, process.pid)); // it never rejects
  last = next;
  return next;
}

function endHere(target: EndTarget, asked: Asked): ReturnType<typeof endProcess> {
  const deadline = Date.now() + END_TIMEOUT_MS;
  return endProcess({ ...endIo, platform: process.platform, read: () => readTable(asked), isOver: () => Date.now() >= deadline }, target);
}

async function answerTo(question: HealthQuestion): Promise<HealthAnswer> {
  if (question.kind === 'machine') return { kind: 'machine', reading: await readMachine(process.platform, machine) };
  if (question.kind === 'end') return { kind: 'end', outcome: await endHere(question.target, question) };
  return { kind: 'processes', table: await readTable(question) };
}

parentPort?.on('message', (question: HealthQuestion) => {
  void answerTo(question).then((answer) => parentPort?.postMessage(answer));
});
