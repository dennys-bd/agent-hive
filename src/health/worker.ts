// The daemon's sampling thread (#975): it reads and answers, nothing else. The timer, the history and the pressure rule are the main thread's,
// so an end of this thread costs one sample. A child started here, or a read of /proc, never holds the main loop.
import { parentPort, workerData } from 'node:worker_threads';
import { machineIo, readMachine } from './read-machine.js';

const io = machineIo((workerData as { home: string }).home);

parentPort?.on('message', (message: unknown) => {
  if (message !== 'machine') return;
  void readMachine(process.platform, io).then((reading) => parentPort?.postMessage(reading));
});
