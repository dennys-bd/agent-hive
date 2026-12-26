// The Hive's own Node for a distro that has none that works (#1314). One checked archive in the Hive's home, downloaded on the first need of
// any distro; one job per distro that copies it in; and why the last job of a distro failed. The plain linux-x64 build of nodejs.org does not
// load on WSL 1, whose kernel refuses its segments; the glibc-217 one keeps 4 KiB pages and needs no libstdc++. The hash is SHASUMS256.txt's.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { download, type DownloadLimits } from '../editor-fetch.js';
import { MachineError } from '../machine.js';
import type { MachineId } from '../types.js';
import { type InstallDeps, NODE_DOWNLOADING, NODE_FAILED, type NodeFallback } from './helper-install.js';
import { wslArgv, wslEnv } from './wsl-exe.js';

const ARCHIVE_MAX = 100 * 1024 * 1024; // the pinned one is 64 MB
const COPY_MS = 3 * 60_000;
const OUTPUT_MAX = 4096;
const UNFIT_CODE = 86; // no tool of the line exits with it

export interface NodePin { version: string; url: string; sha256: string; entry: string } // entry: bin/node's path in the archive
export const HIVE_NODE: NodePin = {
  version: '24.22.3',
  url: 'https://unofficial-builds.nodejs.org/download/release/v24.22.3/node-v24.22.3-linux-x64-glibc-217.tar.gz',
  sha256: '773167bade05e3b2a9b34a6a58ca176274818f45dbbbf13c9d81726a04b9b3b5',
  entry: 'node-v24.22.3-linux-x64-glibc-217/bin/node',
};

/** The copy arrived whole and its node does not run there, or is another version: the distro needs its own. */
export class NodeUnfit extends Error {}

// $1 the folder, $2 the entry, $3 the version. tar reads the whole archive, so a cut pipe fails it and nothing is renamed. The rename is what
// lets the file change under a helper that runs on it. One temporary folder by a fixed name, so what a copy cut by a shutdown left goes here.
// umask and the chmod as INSTALL_LINE's. tar's o: as root it would keep the archive's owner, which may be a user of the distro
export const BRING_LINE = [
  'umask 077; new="$1/.node-new"; mkdir -p "$1" && { chmod 700 "$1" || [ -O "$1" ]; } && rm -rf -- "$new" && mkdir "$new" || exit 1; code=1;',
  `if tar -xzof - -C "$new" "$2"; then if [ "$("$new/$2" --version </dev/null 2>/dev/null)" = "v$3" ]; then mv -f "$new/$2" "$1/node" && code=0; else code=${UNFIT_CODE}; fi; fi;`,
  'rm -rf -- "$new"; exit "$code"',
].join(' ');

/** The archive streamed from the disk into one wsl.exe, whose line unpacks it: never held whole in memory. */
export async function bringNode(deps: InstallDeps, folder: string, archive: string, pin: NodePin, signal: AbortSignal): Promise<void> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(COPY_MS)]);
  limit.throwIfAborted();
  const { file, args } = wslArgv(deps.command, deps.distro, ['sh', '-c', BRING_LINE, 'sh', folder, pin.entry, pin.version]);
  const child = deps.spawn(file, args, { env: wslEnv({}, deps.env), windowsHide: true });
  const onAbort = (): void => { child.kill(); };
  limit.addEventListener('abort', onAbort, { once: true });
  let output = '';
  const keep = (chunk: Buffer): void => { output = (output + chunk.toString('utf8')).slice(-OUTPUT_MAX); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  try {
    const ended = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    pipeline(createReadStream(archive), child.stdin).catch(() => undefined); // a child that died first, or a file cut short: the exit code says so
    const code = await ended;
    if (code === UNFIT_CODE) throw new NodeUnfit(`Node ${pin.version} does not run there`);
    if (code !== 0) throw new MachineError(`node copy exited with ${code}`, { code: code ?? undefined, stdout: output });
  } finally {
    limit.removeEventListener('abort', onAbort);
  }
}

/** An error for hive.log. One with a code is named by it alone: an fs error's or a distro's message may hold a path of the user's. */
export function causeOf(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const { code, cause } = err as { code?: unknown; cause?: unknown };
  if (typeof code === 'string' || typeof code === 'number') return `${err.name} ${code}`;
  const inner = cause instanceof Error ? (cause as { code?: unknown }).code : undefined;
  return typeof inner === 'string' ? `${err.message} (${inner})` : err.message; // fetch says only "fetch failed"
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The pinned archive in `<home>/node/`, downloaded when the kept one is missing or no longer matches. */
async function fetchArchive({ home, pin, limits }: NodeStoreDeps, signal: AbortSignal): Promise<string> {
  const folder = join(home, 'node');
  const name = basename(new URL(pin.url).pathname);
  const file = join(folder, name);
  if (await sha256Of(file).catch(() => undefined) === pin.sha256) return file;
  await mkdir(folder, { recursive: true });
  const part = `${file}.part`;
  try {
    await download(pin.url, () => createWriteStream(part), signal, () => undefined, { maxBytes: ARCHIVE_MAX, ...limits });
    if (await sha256Of(part) !== pin.sha256) throw new Error(`${pin.url}: its SHA-256 is not the pinned one`);
    await rename(part, file);
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
  const others = (await readdir(folder)).filter((other) => other !== name);
  await Promise.all(others.map((other) => rm(join(folder, other), { force: true, recursive: true }).catch(() => undefined))); // an older pin's: only disk space
  return file;
}

// `work` goes on without the caller that stopped waiting
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export type NodeCopy = (archive: string, signal: AbortSignal) => Promise<void>;
export interface NodeStoreDeps {
  home: string; // the Hive's, on the host
  pin: NodePin;
  limits?: DownloadLimits; // a test's archive comes over http
  onNode(machine: MachineId): void; // a distro's job started or ended; never after close()
  log(line: string): void;
}
export interface NodeStore {
  readonly pin: NodePin;
  archive(signal: AbortSignal): Promise<string>; // calls made at once share one download
  bring(machine: MachineId, fallback: NodeFallback, copy: NodeCopy, signal: AbortSignal): Promise<boolean>; // the machine's job, or the one it runs; false when it was cut short. Never rejects
  fail(machine: MachineId): void; // the Node was brought and still is not there
  stateOf(machine: MachineId): string | undefined; // node_downloading while its job runs, then the reason one that failed left. Asks nothing of the distro
  forget(machine: MachineId): void; // drops the reason; a running job is not touched
  close(): void;
}

/** One per server: what every distro's machine shares (#1314). */
export function createHiveNodes(deps: NodeStoreDeps): NodeStore {
  const closing = new AbortController();
  const jobs = new Map<MachineId, Promise<boolean>>();
  const reasons = new Map<MachineId, string>();
  let fetching: Promise<string> | undefined;
  const archive = (signal: AbortSignal): Promise<string> => {
    if (closing.signal.aborted) return Promise.reject(new Error('the Hive is closing'));
    fetching ??= fetchArchive(deps, closing.signal).finally(() => { fetching = undefined; });
    return unlessAborted(fetching, signal);
  };
  const run = async (machine: MachineId, fallback: NodeFallback, copy: NodeCopy, signal: AbortSignal): Promise<boolean> => {
    let reason: string | undefined;
    try {
      await copy(await archive(signal), signal);
    } catch (err) {
      reason = err instanceof NodeUnfit ? fallback : NODE_FAILED;
      if (!signal.aborted) deps.log(`${machine}: the Hive's Node could not be brought: ${causeOf(err)}`);
    }
    jobs.delete(machine);
    if (signal.aborted) return false;
    if (reason !== undefined) reasons.set(machine, reason);
    deps.onNode(machine);
    return true;
  };
  return {
    pin: deps.pin, archive,
    bring: (machine, fallback, copy, signal) => {
      const known = jobs.get(machine);
      if (known !== undefined) return known;
      if (closing.signal.aborted) return Promise.resolve(false);
      reasons.delete(machine);
      const job = run(machine, fallback, copy, AbortSignal.any([closing.signal, signal]));
      jobs.set(machine, job);
      deps.onNode(machine);
      return job;
    },
    fail: (machine) => { reasons.set(machine, NODE_FAILED); },
    stateOf: (machine) => (jobs.has(machine) ? NODE_DOWNLOADING : reasons.get(machine)),
    forget: (machine) => { reasons.delete(machine); },
    close: () => closing.abort(),
  };
}
