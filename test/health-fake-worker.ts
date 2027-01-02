import { EventEmitter } from 'node:events';
import type { HealthWorker } from '../src/health/sampler.js';
import type { EndedPty, EndOutcome, EndTarget, FolderReading, HealthAnswer, HealthQuestion, MachineReading, ProcessTable, PtyRef } from '../src/health/types.js';
import type { SizeWorker } from '../src/health/worktrees-size.js';

/** A sampling thread that reads nothing (#975): the test answers for it. */
export class FakeHealthWorker extends EventEmitter {
  asked = 0; // for the machine
  tables: PtyRef[][] = []; // #978: each question for a table, with its ptys
  endedAsked: EndedPty[][] = []; // #981: each question for a table, with the ptys that ended
  ends: EndTarget[] = []; // #981: each question for an end
  ended = false;
  listenersAtUnref = -1; // a message listener attached after unref() would hold the process again

  postMessage(question: HealthQuestion): void {
    if (question.kind === 'machine') this.asked += 1;
    else if (question.kind === 'end') this.ends = [...this.ends, question.target];
    else {
      this.tables = [...this.tables, question.ptys];
      this.endedAsked = [...this.endedAsked, question.ended];
    }
  }
  unref(): void { this.listenersAtUnref = this.listenerCount('message') + this.listenerCount('error') + this.listenerCount('exit'); }
  async terminate(): Promise<number> {
    this.ended = true;
    this.emit('exit', 1); // as the real one does
    return 1;
  }

  answer(reading: MachineReading): void { this.emit('message', { kind: 'machine', reading } satisfies HealthAnswer); }
  answerTable(table?: ProcessTable): void { this.emit('message', { kind: 'processes', table } satisfies HealthAnswer); }
  answerEnd(outcome: EndOutcome): void { this.emit('message', { kind: 'end', outcome } satisfies HealthAnswer); }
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
