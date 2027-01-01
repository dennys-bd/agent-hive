// The machine's side of channel 1 (#937): a request checked against its method's params, called on the machine with the request's signal
// and emit standing in for the caller's, which cannot cross, and its answer or failure encoded as machine-wire.ts says. Free of node: like
// the rest of src/remote/.
import type { EndTarget } from '../health/types.js';
import type { AskedPtys, ExecOptions, Machine, RunProcess } from '../machine.js';
import { CHANNEL, isRecord, RemoteError } from './frames.js';
import {
  type BigIntStats, CALL_PARAMS, capFromWire, type Check, type Dirent, encodeDirent, encodeStats, FS_METHODS, FS_PARAMS, type FsMethod, fitsParams, remoteErrorOf,
  type Stats,
} from './machine-wire.js';
import type { Mux, RequestContext } from './protocol.js';
import { type EndTree, serveProcesses } from './process-serve.js';

export type Serve = (machine: Machine, args: unknown[], ctx: RequestContext) => Promise<unknown>;
export type Served = { checks: readonly Check[]; serve: Serve };
type FsCall = (...args: unknown[]) => Promise<unknown>;

// JSON would cross a Stats or a Dirent without its is*: each crosses as machine-wire.ts encodes it
function answerOf(name: FsMethod, args: unknown[], answer: unknown): unknown {
  if (name === 'stat' || name === 'lstat') return encodeStats(answer as Stats | BigIntStats);
  const options = args[1];
  if (name === 'readdir' && isRecord(options) && options.withFileTypes === true) return (answer as Dirent[]).map(encodeDirent);
  return answer;
}

const serveFs = (name: FsMethod): Serve => async (machine, args) => {
  const fs = machine.fs as unknown as Record<FsMethod, FsCall>;
  return answerOf(name, args, await fs[name](...args));
};

// Only the named fields, never the peer's record spread: execFile and spawn take more options (shell, uid) than a machine call carries
const pick = <T extends object>(from: unknown, keys: readonly (keyof T)[]): Partial<T> => {
  const record = (from ?? {}) as Record<keyof T, unknown>;
  return Object.fromEntries(keys.filter((key) => record[key] !== undefined).map((key) => [key, record[key]])) as Partial<T>;
};
const EXEC_KEYS = ['env', 'maxBuffer', 'input', 'timeout', 'cwd'] as const satisfies readonly (keyof ExecOptions)[];
const RUN_KEYS = ['input', 'timeoutMs', 'maxBytes', 'tailOnly', 'windowsVerbatimArguments'] as const satisfies readonly (keyof RunProcess)[];

const serveExec: Serve = (machine, [file, args, opts], ctx) =>
  machine.exec(file as string, args as string[], { ...pick<ExecOptions>(opts, EXEC_KEYS), signal: ctx.signal });

const serveRun: Serve = (machine, [p], ctx) => {
  const { command, args, cwd, env } = p as RunProcess;
  const run = { ...(p as RunProcess), maxBytes: capFromWire((p as RunProcess).maxBytes) };
  return machine.run({ command, args, cwd, env, ...pick<RunProcess>(run, RUN_KEYS), signal: ctx.signal, onOutput: (text) => ctx.emit(text) });
};

// Open until the caller's close() cancels the request, or until the watcher fails, whose error is the request's answer. A cancel that
// crossed the request aborts the signal before this runs, and then nothing is watched
const serveWatch: Serve = (machine, [path, options], ctx) => new Promise((resolve, reject) => {
  if (ctx.signal.aborted) {
    resolve(undefined);
    return;
  }
  const { recursive } = options as { recursive: boolean };
  const watcher = machine.watch(path as string, { recursive }, (filename) => ctx.emit(filename), reject);
  ctx.signal.addEventListener('abort', () => {
    watcher.close();
    resolve(undefined);
  }, { once: true });
});

// Only its two lists, never the peer's record
const askedOf = (wire: unknown): AskedPtys => {
  const { ptyIds, endedIds } = wire as AskedPtys;
  return { ptyIds, endedIds };
};

// #979: a distro's helper has it, and no other machine
const serveHealth: Serve = async (machine, [asked], ctx) => {
  if (machine.health === undefined) throw new RemoteError('not_supported', 'the machine answers no health');
  return machine.health(asked === undefined ? undefined : askedOf(asked), { signal: ctx.signal });
};

// Only its four fields, as askedOf does with its two lists
const targetOf = (wire: unknown): EndTarget => {
  const { pid, startKey, ptyId, bootId } = wire as EndTarget;
  return { pid, startKey, ptyId, bootId };
};

const serveEnd: Serve = async (machine, [target, asked], ctx) => {
  if (machine.endProcess === undefined) throw new RemoteError('not_supported', 'the machine ends no process');
  return machine.endProcess(targetOf(target), askedOf(asked), { signal: ctx.signal });
};

const MAX_ECHOED_METHOD = 200; // protocol.ts' cut of a peer's method name in an answer

// a Map, so a method named after an Object.prototype member (toString) serves nothing
const SERVED = new Map<string, Served>([
  ...FS_METHODS.map((name): [string, Served] => [`fs.${name}`, { checks: FS_PARAMS[name], serve: serveFs(name) }]),
  ['exec', { checks: CALL_PARAMS.exec, serve: serveExec }],
  ['run', { checks: CALL_PARAMS.run, serve: serveRun }],
  ['watch', { checks: CALL_PARAMS.watch, serve: serveWatch }],
  ['health', { checks: CALL_PARAMS.health, serve: serveHealth }],
  ['endProcess', { checks: CALL_PARAMS.endProcess, serve: serveEnd }],
]);

/** endTree (#1345): what ends a process when its link or its caller is gone; absent, SIGKILL to the process alone. */
export interface ServeOptions { endTree?: EndTree }
const endAlone: EndTree = (child) => { child.kill('SIGKILL'); };

/** Answers channel 1 of `mux` with `machine` (#937): the helper (#941) serves its distro's local machine with it. */
export function serveMachine(mux: Mux, machine: Machine, { endTree = endAlone }: ServeOptions = {}): void {
  const methods = new Map([...SERVED, ...serveProcesses(endTree)]); // a process outlives its request's turn: its table is this mux's own
  mux.onRequest(CHANNEL.machine, async (method, params, ctx) => {
    const served = methods.get(method);
    if (served === undefined) throw new RemoteError('unknown_method', `the machine serves no ${method.slice(0, MAX_ECHOED_METHOD)}`);
    // checked here, so a bad frame never reaches the machine with undefined arguments
    if (!fitsParams(params, served.checks)) throw new RemoteError('bad_params', `the params of ${method} are not its shape`);
    try {
      return await served.serve(machine, params, ctx);
    } catch (err) {
      throw remoteErrorOf(err);
    }
  });
}
