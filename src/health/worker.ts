// The daemon's sampling thread (#975): it reads and answers. The timer, the history, the pressure rule and the tables (#978) are the main
// thread's, so an end of this thread costs one sample. A child started here, or a read of /proc, never holds the main loop. What it keeps between
// two questions is the last ports (#980) and the resident PowerShell: a new thread only reads them sooner.
import { parentPort, workerData } from 'node:worker_threads';
import { createPorts } from './ports.js';
import { portsOn } from './ports-commands.js';
import { machineIo, readMachine } from './read-machine.js';
import { processIo, readProcesses } from './read-processes.js';
import { type HealthAnswer, type HealthQuestion, type ProcessTable, type PtyRef, TABLE_IDLE_MS } from './types.js';

const { home, tableIdleMs = TABLE_IDLE_MS } = workerData as { home: string; tableIdleMs?: number }; // tableIdleMs: a test's shorter limit
const machine = machineIo(home);
const processes = processIo(tableIdleMs);
const ports = createPorts(portsOn(process.platform, processes), processes.now);

async function tableWithPorts(ptys: readonly PtyRef[]): Promise<ProcessTable | undefined> {
  const table = await readProcesses(process.platform, processes, ptys, process.pid);
  return table === undefined ? undefined : ports.addTo(table);
}

async function answerTo(question: HealthQuestion): Promise<HealthAnswer> {
  if (question.kind === 'machine') return { kind: 'machine', reading: await readMachine(process.platform, machine) };
  return { kind: 'processes', table: await tableWithPorts(question.ptys) };
}

parentPort?.on('message', (question: HealthQuestion) => {
  void answerTo(question).then((answer) => parentPort?.postMessage(answer));
});
