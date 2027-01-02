// The signal and the wait of an end (#981), for the worker thread and for a distro's helper: node: modules only, since the helper bundles it.
import { setTimeout as sleep } from 'node:timers/promises';
import type { EndIo } from './end-process.js';

export const endIo: EndIo = { signal: (pid, name) => { process.kill(pid, name); }, sleep: (ms) => sleep(ms) };
