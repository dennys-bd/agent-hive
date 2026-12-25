// The machine's side of a long-lived process (#1345): a child kept under the host's key while it lives, its output handed over one read at
// a time, so the link and this side never hold more than the child's own pipe buffer. Free of node: like the rest of src/remote/.
import { type MachineChild, MachineError, type ProcessOptions } from '../machine.js';
import { RemoteError } from './frames.js';
import type { Serve, Served } from './machine-serve.js';
import { CALL_PARAMS } from './machine-wire.js';

/** Kills a child whose link or caller is gone, with what it started. */
export type EndTree = (child: MachineChild) => void;
type Reader = () => Promise<Uint8Array | null>;
interface Held { child: MachineChild; stdout: Reader; stderr: Reader }

// Listening from the child's start: Node resumes output nobody listens to at the exit, and a short-lived child's would be lost before the
// first read came. One read at a time, which is all the host sends
function readerOf(stream: MachineChild['stdout']): Reader {
  let isOver = false;
  let wake = (): void => undefined;
  const over = (): void => {
    isOver = true;
    wake();
  };
  stream.on('readable', () => wake());
  for (const event of ['end', 'error', 'close']) stream.once(event, over);
  return async () => {
    for (;;) {
      const chunk = stream.read() as Uint8Array | null;
      if (chunk !== null) return chunk;
      if (isOver) return null;
      await new Promise<void>((resolve) => { wake = resolve; });
    }
  };
}

const started = (held: Map<string, Held>, endTree: EndTree): Serve => (machine, args, ctx) => new Promise((resolve, reject) => {
  const [key, command, argv, options] = args as [string, string, string[], ProcessOptions];
  if (ctx.signal.aborted) return resolve(undefined); // the cancel crossed the request: nothing starts
  if (held.has(key)) return reject(new RemoteError('bad_params', 'the key of a process still running'));
  const { cwd, env, windowsVerbatimArguments } = options; // the named fields only: spawn takes more (shell, uid) than a machine call carries
  const child = machine.process(command, argv, { cwd, env, windowsVerbatimArguments });
  const onAbort = (): void => endTree(child);
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  const drop = (): void => {
    held.delete(key);
    ctx.signal.removeEventListener('abort', onAbort);
  };
  // first: a spawn out of file descriptors has no pipes, so what follows throws, and its error with no listener would end the helper
  child.on('error', (err) => {
    if (child.pid !== undefined) return; // a signal that could not be sent: the child runs on
    drop();
    reject(err);
  });
  held.set(key, { child, stdout: readerOf(child.stdout), stderr: readerOf(child.stderr) });
  child.stdin.on('error', () => undefined); // EPIPE: the write waiting for it carries it
  child.on('exit', (code, signal) => ctx.emit({ code, signal }));
  child.once('close', () => {
    drop();
    resolve(undefined);
  });
});

/** The five methods of a process, over a table of children of their own: one per served mux. */
export function serveProcesses(endTree: EndTree): [string, Served][] {
  const held = new Map<string, Held>();
  const of = (args: unknown[]): Held | undefined => held.get(args[0] as string);
  const read: Serve = async (_machine, args) => (await of(args)?.[args[1] as 'stdout' | 'stderr']()) ?? null;
  const write: Serve = (_machine, args) => new Promise((resolve, reject) => {
    const child = of(args)?.child;
    if (child === undefined) return reject(new MachineError('the process has ended', { code: 'EPIPE' }));
    // a child that never started has its own error to tell: a write beside it must not tell another
    child.stdin.write(args[1] as Uint8Array, (err) => (err && child.pid !== undefined ? reject(err) : resolve(undefined)));
  });
  const end: Serve = async (_machine, args) => {
    const stdin = of(args)?.child.stdin;
    // the host ends only once its writes were answered: one still pending is of a stdin its caller destroyed, and end() would wait behind it
    if (stdin !== undefined && stdin.writableLength > 0) stdin.destroy();
    else stdin?.end();
  };
  const kill: Serve = async (_machine, args) => { of(args)?.child.kill(args[1] as NodeJS.Signals | number); };
  return [
    ['process', { checks: CALL_PARAMS.process, serve: started(held, endTree) }],
    ['process.read', { checks: CALL_PARAMS['process.read'], serve: read }],
    ['process.write', { checks: CALL_PARAMS['process.write'], serve: write }],
    ['process.end', { checks: CALL_PARAMS['process.end'], serve: end }],
    ['process.kill', { checks: CALL_PARAMS['process.kill'], serve: kill }],
  ];
}
