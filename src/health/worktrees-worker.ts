// One folder's walk (#982), in a thread of its own: it blocks the thread for as long as it lasts, which the sampler's may not be (#975).
// It posts one reading and ends, so a folder that takes too long is stopped with its thread and costs no other.
import { parentPort, workerData } from 'node:worker_threads';
import { readFolder } from './folder-size.js';

parentPort?.postMessage(readFolder((workerData as { folder: string }).folder));
