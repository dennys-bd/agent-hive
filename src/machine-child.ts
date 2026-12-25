// The host's side of a process on the far side of a mux (#1345): a MachineChild whose streams and events are requests on channel 1. It
// pulls the output one read at a time per stream, so a caller that stops reading stops the process, as a local pipe does. Answered at once,
// before the link is there. Not in src/remote/, which holds no node: import. Known limit: a destroyed stdout is not closed at the process,
// which waits on its full pipe until it is killed, where a local one gets EPIPE; and close then waits for whatever else holds that pipe.
import { EventEmitter } from 'node:events';
import { constants } from 'node:os';
import { Readable, Writable } from 'node:stream';
import { type MachineChild, MachineError, type ProcessOptions } from './machine.js';
import { CHANNEL } from './remote/frames.js';
import { asBuffer, type ExitValues, exitOf, machineErrorOf } from './remote/machine-wire.js';
import type { Mux } from './remote/protocol.js';

type Signal = NodeJS.Signals | number;
type Output = 'stdout' | 'stderr';
type Start = () => Promise<{ mux: Mux; options: ProcessOptions }>;
// A write as big as the caller's would hold the link behind it, and one over the frame cap would leave the channel out of step
const STDIN_SLICE_BYTES = 64 * 1024;
const NO_EXIT: ExitValues = { code: null, signal: null };

const nameOf = (signal: Signal): string =>
  (typeof signal === 'string' ? signal : Object.entries(constants.signals).find(([, number]) => number === signal)?.[0] ?? 'SIGTERM');

class MuxChild extends EventEmitter {
  readonly pid = undefined; // the distro's own means nothing on the host
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  private readonly key = crypto.randomUUID();
  private readonly opened: Promise<Mux | undefined>; // the link once `process` is on it; undefined when it never will be
  private open: (mux: Mux | undefined) => void = () => undefined;
  private link: Mux | undefined;
  private exit: ExitValues | undefined;
  private readonly lastPull: Record<Output, Promise<unknown>> = { stdout: Promise.resolve(), stderr: Promise.resolve() };
  private isOver = false; // the end was decided: nothing but its own events fires after it

  constructor(command: string, args: readonly string[], start: Start) {
    super();
    this.opened = new Promise((resolve) => { this.open = resolve; });
    this.stdin = this.input();
    this.stdout = this.output('stdout');
    this.stderr = this.output('stderr');
    const ended = Promise.all([this.stdout, this.stderr].map((stream) => new Promise((resolve) => stream.once('close', resolve))));
    void this.run(command, args, start, ended);
  }

  kill(signal: Signal = 'SIGTERM'): boolean {
    if (this.isOver || this.exit !== undefined) return false;
    if (signal === 0) return true; // a question, as Node's: is it running
    if (this.link === undefined) {
      this.finish(undefined, { code: null, signal: nameOf(signal) });
      return true;
    }
    // sent after the start on the same channel, so it never overtakes it; a link that is gone has ended the process already
    this.link.request(CHANNEL.machine, 'process.kill', [this.key, signal]).catch(() => undefined);
    return true;
  }

  private async run(command: string, args: readonly string[], start: Start, ended: Promise<unknown>): Promise<void> {
    try {
      const { mux, options } = await start();
      if (this.isOver) return; // killed while the link was coming
      const closed = mux.request(CHANNEL.machine, 'process', [this.key, command, args, options], { onEvent: (data) => this.onExit(exitOf(data)) });
      this.link = mux;
      this.open(mux);
      await closed;
      await ended; // the last reads are still to be answered, or the caller has paused
      if (this.isOver) return;
      this.isOver = true;
      const { code, signal } = this.exit ?? NO_EXIT;
      setImmediate(() => this.emit('close', code, signal)); // out of this try: a listener's throw surfaces, as a local child's does
    } catch (err) {
      this.finish(machineErrorOf(err));
    }
  }

  private onExit(values: ExitValues): void {
    if (this.isOver || this.exit !== undefined) return;
    this.exit = values;
    this.stdin.destroy();
    // out of the mux's guard, which would swallow a listener's throw; apart, so that throw does not leave the output unread
    setImmediate(() => this.emit('exit', values.code, values.signal));
    setImmediate(() => this.resumeAll());
  }

  // As Node at a child's exit: output nobody reads must not keep close from firing
  private resumeAll(): void {
    for (const stream of [this.stdout, this.stderr]) if (stream.readable) stream.resume();
    for (const name of ['stdout', 'stderr'] as const) if (this[name].destroyed) void this.drain(name);
  }

  // What a stream the caller destroyed left at the far side: unread, it would keep the process's close, and its place there, for ever
  private async drain(name: Output): Promise<void> {
    if (this[name].readableEnded) return;
    while (!this.isOver && await this.pull(name) !== null);
  }

  // The end that is not the process's own close: a kill before the start, a start or a link that failed. The streams end with no error of
  // their own, since a caller listens for one on the child alone
  private finish(error: MachineError | undefined, exit?: ExitValues): void {
    if (this.isOver) return;
    this.isOver = true;
    this.open(undefined);
    this.stdin.destroy();
    for (const stream of [this.stdout, this.stderr]) stream.push(null);
    this.resumeAll();
    const { code, signal } = this.exit ?? exit ?? NO_EXIT;
    setImmediate(() => {
      if (exit !== undefined) this.emit('exit', code, signal);
      try {
        if (error !== undefined) this.emit('error', error); // with no listener it throws, as a local child's does
      } finally {
        this.emit('close', code, signal);
      }
    });
  }

  private output(name: Output): Readable {
    const stream: Readable = new Readable({
      read: () => {
        void this.pull(name).then((bytes) => { stream.push(this.isOver ? null : bytes); });
      },
      destroy: (err, done) => {
        if (this.exit !== undefined) void this.drain(name);
        done(err);
      },
    });
    return stream;
  }

  // One at a time per stream: a drain waits for the read its stream had pending
  private pull(name: Output): Promise<Buffer | null> {
    const next = this.lastPull[name].then(() => this.ask(name));
    this.lastPull[name] = next;
    return next;
  }

  private async ask(name: Output): Promise<Buffer | null> {
    const mux = await this.opened;
    if (mux === undefined) return null;
    try {
      const answer = await mux.request(CHANNEL.machine, 'process.read', [this.key, name]);
      return answer === null ? null : asBuffer(answer);
    } catch (err) {
      this.finish(machineErrorOf(err)); // what was not read is lost: the caller must not take the rest for the whole
      return null;
    }
  }

  private input(): Writable {
    const end = async (): Promise<void> => { await (await this.opened)?.request(CHANNEL.machine, 'process.end', [this.key]); };
    const stream: Writable = new Writable({
      write: (chunk: Buffer, _encoding, done) => { this.send(chunk).then(() => done(), (err: unknown) => done(machineErrorOf(err))); },
      final: (done) => {
        end().then(() => done(), () => done()); // only a lost link refuses it, and the child tells that
      },
      destroy: (err, done) => {
        // the caller's own destroy, a failed pipeline's included: the process must see its input end
        if (!this.isOver && this.exit === undefined && !stream.writableFinished) end().catch(() => undefined);
        done(err);
      },
    });
    return stream;
  }

  private async send(chunk: Buffer): Promise<void> {
    const mux = await this.opened;
    if (mux === undefined) return;
    try {
      for (let at = 0; at < chunk.length; at += STDIN_SLICE_BYTES) {
        await mux.request(CHANNEL.machine, 'process.write', [this.key, chunk.subarray(at, at + STDIN_SLICE_BYTES)]);
      }
    } catch (err) {
      const error = machineErrorOf(err);
      if (error.code !== MachineError.UNAVAILABLE) throw error; // a lost link is the child's error, never stdin's too
    }
  }
}

/** A process on the machine `mux` leads to (#1345). Both promises may settle late: what is written waits, and a kill before then starts
 *  nothing. A rejection of either is the child's error. */
export function muxChild(mux: () => Promise<Mux>, command: string, args: readonly string[], options: () => Promise<ProcessOptions>): MachineChild {
  const start: Start = async () => ({ mux: await mux(), options: await options() });
  return new MuxChild(command, args, start) as unknown as MachineChild; // Pick's `on` answers ChildProcess's own `this`
}
