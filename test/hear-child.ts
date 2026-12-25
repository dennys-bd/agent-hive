// What the tests of a long-lived process listen to (#1345): every event in order, the output so far and the close.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { type MachineChild, MachineError } from '../src/machine.js';

const GONE_MS = 10_000; // a loaded CI runner reaps late
const POLL_MS = 25;

export interface Heard { events: unknown[][]; stdout(): Buffer; stderr(): Buffer; line(): Promise<string>; closed: Promise<void> }

/** Listens to `child` from now on. An error is heard as its code and reason. line(): stdout's first line, once it is whole. */
export function hear(child: MachineChild): Heard {
  const events: unknown[][] = [];
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const closed = new Promise<void>((resolve) => {
    child.on('exit', (code, signal) => { events.push(['exit', code, signal]); });
    child.on('error', (error) => { events.push(['error', ...(error instanceof MachineError ? [error.code, error.reason] : [error.message])]); });
    child.on('close', (code, signal) => { events.push(['close', code, signal]); resolve(); });
  });
  const stdout = (): Buffer => Buffer.concat(out);
  const first = new Promise<string>((resolve) => {
    child.stdout.on('data', (chunk: Buffer) => {
      out.push(chunk);
      if (chunk.includes('\n')) resolve(stdout().toString('utf8').split('\n')[0]!);
    });
  });
  child.stderr.on('data', (chunk: Buffer) => { err.push(chunk); });
  const ended = closed.then((): never => { throw new Error(`the process closed before its first line: ${JSON.stringify(events)}`); });
  ended.catch(() => undefined); // only line() reads it
  return { events, stdout, stderr: () => Buffer.concat(err), line: () => Promise.race([first, ended]), closed };
}

/** Waits until no process of this host has `pid`. */
export async function untilGone(pid: number): Promise<void> {
  const deadline = Date.now() + GONE_MS;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    assert.ok(Date.now() < deadline, `process ${pid} is still running`);
    await sleep(POLL_MS);
  }
}
