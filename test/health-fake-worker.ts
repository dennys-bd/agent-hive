import { EventEmitter } from 'node:events';
import type { HealthWorker } from '../src/health/sampler.js';
import type { FolderReading, MachineReading } from '../src/health/types.js';
import type { SizeWorker } from '../src/health/worktrees-size.js';

/** A sampling thread that reads nothing (#975): the test answers for it. */
export class FakeHealthWorker extends EventEmitter {
  asked = 0;
  ended = false;
  listenersAtUnref = -1; // a message listener attached after unref() would hold the process again

  postMessage(): void { this.asked += 1; }
  unref(): void { this.listenersAtUnref = this.listenerCount('message') + this.listenerCount('error') + this.listenerCount('exit'); }
  async terminate(): Promise<number> {
    this.ended = true;
    this.emit('exit', 1); // as the real one does
    return 1;
  }

  answer(reading: MachineReading): void { this.emit('message', reading); }
  fail(message: string): void { this.emit('error', new Error(message)); }
  leave(code: number): void { this.emit('exit', code); }
}

export const asWorker = (fake: FakeHealthWorker): HealthWorker => fake as unknown as HealthWorker;

/** A folder's thread that walks nothing (#982): the test answers for it. */
export class FakeSizeWorker extends FakeHealthWorker {
  constructor(readonly folder: string) { super(); }
  read(reading: FolderReading): void { this.emit('message', reading); }
}

export const asSizeWorker = (fake: FakeSizeWorker): SizeWorker => fake as unknown as SizeWorker;
