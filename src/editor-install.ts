// The editor's installs (#780): language servers and syntax packages in folders the Hive manages under <hiveHome>/editor/, never in the
// config. An install builds in a temp folder beside its target and is renamed into place at the end, so a failure or a cancel leaves the
// previous install as it was. The requires check and every step run with the env,
// on the disk and with the programs its deps name: the host's, or a distro's (#1346, editor-machines.ts).
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import path, { win32 } from 'node:path';
import type { Writable } from 'node:stream';
import type { Machine, MachineFs } from './machine.js';
import { localFs } from './machine-local-fs.js';
import { isUnavailable } from './machines.js';
import { download, type DownloadLimits, type Latest, latestOf, REGISTRIES, type Registries } from './editor-fetch.js';
import { type ExecCommand, type ExecLookup, findExec, resolveExec } from './exec-path.js';
import { githubStep, npmStep, openVsxStep, type StepContext, toolchainStep } from './editor-unpack.js';
import { findOnPath } from './formatter-detect.js';
import { type Arch, requiredTools, serverDef, unpackTool } from './languages.js';
import { posixShell } from './posix-shell.js';
import { type EditorInstalls, type InstallAction, type InstallState, type InstallTarget, SERVER_IDS, type ServerId, SYNTAX_IDS, type SyntaxId } from './types.js';

/** What an installer reports (#1346): it knows no machine, which who made it adds. */
export type InstallerEvent = InstallTarget & { state: InstallState };

export interface StepExecOptions { env: NodeJS.ProcessEnv; cwd?: string; signal?: AbortSignal; timeout?: number; maxBuffer: number; windowsVerbatimArguments: boolean }
export type StepExecError = Error & { code?: string | number | null };
/** How an install's programs run (#635): node's execFile and the resolver's own file check; a test fakes both to see what a win32 step starts. */
export interface StepExec {
  execFile(file: string, args: readonly string[], options: StepExecOptions, done: (err: StepExecError | null, stdout: string, stderr: string) => void): void;
  isFile?(file: string): boolean;
}
export interface InstalledFile { version: string; installedAt: string }
export type ActOutcome = { status: 200 | 202; state: InstallState } | { status: 409; message: string };
/** The disk an install is written on (#1346). sink: where a download's bytes go. */
export type InstallDisk = Pick<MachineFs, 'access' | 'stat' | 'readdir' | 'readFile' | 'writeFile' | 'mkdir' | 'rename' | 'rm' | 'chmod'> & { sink(file: string): Writable };
export const HOST_DISK: InstallDisk = { ...localFs, sink: (file) => createWriteStream(file) };
export interface InstallerDeps {
  home: string;
  onState(event: InstallerEvent): void; // the state stream's editorInstall
  env?(): NodeJS.ProcessEnv; // the daemon's; a test passes its stubs' PATH
  registries?: Registries;
  arch?: Arch;
  platform?: NodeJS.Platform; // process.platform; a test passes win32 (#635)
  downloads?: DownloadLimits; // a test's: plain http to its local registry, a small cap
  exec?: StepExec; // node's execFile; a test fakes it with a Windows disk (#635)
  beforeSwap?(target: InstallTarget): Promise<void>; // the item's running processes stop here: an update moves the folder they read from
  refusal?(target: InstallTarget): string | undefined; // #1320: why this machine cannot run an install, asked before anything starts
  disk?: InstallDisk; // HOST_DISK; a distro's (#1346)
  paths?: Machine['paths']; // node:path; never read off platform, which a test sets to win32 over a POSIX disk
  usesOwnTools?: boolean; // a distro (#1346): what unpacks an asset counts in requires, and is the distro's own
}
export interface Installer {
  servers(): Promise<EditorInstalls['servers']>; // all a distro has (#1346)
  installs(): Promise<EditorInstalls>;
  act(target: InstallTarget, action: InstallAction): Promise<ActOutcome>;
}

const INSTALLED = 'installed.json';
const RECORD_MAX = 64 * 1024; // installed.json holds a version and a date
const REMOVE = { recursive: true, force: true, maxRetries: 5 }; // a cancelled program in a distro can still write for a moment (#1346)
const LATEST_CAP_MS = 5_000;
const RUN_OUTPUT_MAX = 16 * 1024 * 1024;
const VERSION_CAP_MS = 5_000;
const SDK_VERSION = /(\d+\.\d+\.\d+[\w.+-]*)/;
const isSystem = (target: InstallTarget): boolean => target.kind === 'server' && serverDef(target.id).install === 'system';

const NODE_EXEC: StepExec = {
  execFile: (file, args, options, done) => { execFile(file, args, { ...options, encoding: 'utf8' }, done); },
};

// Git for Windows' own unzip and tar (#631, #635): searched before PATH, so a Windows tar.exe on PATH never takes a step
const gitUsrBin = (platform: NodeJS.Platform): string[] => {
  const root = platform === 'win32' ? posixShell().gitRoot : undefined;
  return root === undefined ? [] : [win32.join(root, 'usr', 'bin')];
};

// What execFile gets for a program (#635): npm.cmd through cmd.exe on win32. One found nowhere fails as an ENOENT does (stepError's line);
// the .cmd runner's refusal keeps its own, which names no argument's value
function resolveStep(command: string, args: string[], lookup: ExecLookup): ExecCommand | Error {
  if (findExec(command, lookup) === undefined) return new Error(`${command} not found`);
  try {
    return resolveExec(command, args, lookup);
  } catch (err) {
    return err instanceof Error ? err : new Error(`${command} failed`);
  }
}

// A server that ships with its SDK (#782): installed while its tool is on PATH, at the version the tool prints; nothing of the Hive's on disk
async function systemState(tool: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, exec: StepExec, disk: InstallDisk): Promise<InstallState> {
  const binary = await findOnPath(disk, tool, env.PATH ?? '', { platform, isFile: exec.isFile });
  if (binary === undefined) return { state: 'requires', tool };
  const printed = await new Promise<string>((resolve) => {
    const run = resolveStep(binary, ['--version'], { platform, env, isFile: exec.isFile }); // a dart.bat runs through cmd.exe
    if (run instanceof Error) {
      resolve('');
      return;
    }
    exec.execFile(run.file, run.args, { env: { ...env, ...run.env }, timeout: VERSION_CAP_MS, maxBuffer: RUN_OUTPUT_MAX, windowsVerbatimArguments: run.windowsVerbatimArguments }, (_err, stdout, stderr) => resolve(`${stdout}${stderr}`));
  });
  return { state: 'installed', version: SDK_VERSION.exec(printed)?.[1] ?? 'unknown' };
}

/** Where an item lives (#780): <hiveHome>/editor/servers/<id> or <hiveHome>/editor/syntax/<id>. */
export const editorDir = (home: string, target: InstallTarget, paths: Machine['paths'] = path): string =>
  paths.join(home, 'editor', target.kind === 'server' ? 'servers' : 'syntax', target.id);

const isInstalledFile = (raw: unknown): raw is InstalledFile =>
  typeof raw === 'object' && raw !== null && typeof (raw as InstalledFile).version === 'string' && typeof (raw as InstalledFile).installedAt === 'string';

/** An item's installed.json, undefined for none or one that does not read (#780). */
export async function readInstalled(home: string, target: InstallTarget, disk: Pick<InstallDisk, 'readFile'> = HOST_DISK, paths: Machine['paths'] = path): Promise<InstalledFile | undefined> {
  try {
    const raw: unknown = JSON.parse(await disk.readFile(paths.join(editorDir(home, target, paths), INSTALLED), { maxBytes: RECORD_MAX, encoding: 'utf8' }));
    return isInstalledFile(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

const keyOf = (target: InstallTarget): string => `${target.kind}:${target.id}`;

// A promise's value, or undefined once `ms` pass or it fails: a slow registry never holds Settings
const withCap = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(undefined), ms);
  promise.then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(undefined); });
});

const isMissing = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'ENOENT';

// The finished temp folder in place of the old install, which goes only once the new one is there, and comes back when it cannot be. A
// machine that is gone (#1346) cannot take it back now: the item's next install does. The old folder staying is no failure either, for the same
// reason. Answers whether the machine went at that last call
async function swapInto(disk: InstallDisk, tmp: string, dir: string): Promise<boolean> {
  const old = `${tmp}.old`;
  const hadOld = await disk.rename(dir, old).then(() => true, (err: unknown) => { if (isMissing(err)) return false; throw err; });
  await disk.rename(tmp, dir).catch(async (err: unknown) => {
    if (hadOld && !isUnavailable(err)) await disk.rename(old, dir);
    throw err;
  });
  return hadOld ? disk.rm(old, REMOVE).then(() => false, isUnavailable) : false;
}

// The temp folders cut installs left beside `dir` (#1346)
async function leftoversOf(disk: InstallDisk, paths: Machine['paths'], dir: string): Promise<string[]> {
  const parent = paths.dirname(dir);
  const all = await disk.readdir(parent).catch((err: unknown) => { if (isMissing(err)) return []; throw err; });
  return all.filter((name) => name.startsWith(`.${paths.basename(dir)}.tmp-`)).map((name) => paths.join(parent, name));
}

// Best effort: a folder that cannot go, a file locked on Windows, waits for the next install. Only a machine that is gone is told
const removeLeftover = (disk: InstallDisk, folder: string): Promise<void> =>
  disk.rm(folder, REMOVE).catch((err: unknown) => { if (isUnavailable(err)) throw err; });

// The old folder a cut swap left goes back when the item has none, the rest is removed. One that lost its installed.json is no install: a
// removal began on it. The slot in `running` is held, so none of it is in use
async function settleLeftovers(disk: InstallDisk, paths: Machine['paths'], dir: string): Promise<void> {
  const left = await leftoversOf(disk, paths, dir);
  if (left.length === 0) return;
  const has = (file: string): Promise<boolean> => disk.stat(file).then(() => true, (err: unknown) => { if (isMissing(err)) return false; throw err; });
  let kept: string | undefined;
  if (!(await has(dir))) {
    for (const folder of left.filter((name) => name.endsWith('.old'))) if (kept === undefined && (await has(paths.join(folder, INSTALLED)))) kept = folder;
  }
  // locked, it stays where it is, and the install goes on without it
  if (kept !== undefined) await disk.rename(kept, dir).catch((err: unknown) => { if (isUnavailable(err)) throw err; });
  await Promise.all(left.filter((folder) => folder !== kept).map((folder) => removeLeftover(disk, folder)));
}

// A program's failure in the log's last line: never Node's message, which holds the whole command line
function stepError(command: string, err: Error & { code?: string | number | null }): Error {
  if (isUnavailable(err)) return err; // the machine is gone, not the program: job() asks which (#1346)
  if (err.code === 'ENOENT') return new Error(`${command} not found`);
  if (err.name === 'AbortError') return new Error('cancelled');
  return new Error(typeof err.code === 'number' ? `${command} exited with code ${err.code}` : `${command} failed`);
}

interface Job { log: string[]; step: string; version: string }
interface Running { controller: AbortController; ended: Promise<void>; percent?: number } // ended: nothing of the job touches the disk after it

interface StepRun { env: NodeJS.ProcessEnv; cwd?: string; signal: AbortSignal; platform: NodeJS.Platform; exec: StepExec }

function runStep(command: string, args: string[], run: StepRun, job: Job): Promise<string> {
  job.step = [command, args[0]].filter((part) => part !== undefined).join(' ');
  job.log.push(`> ${job.step}`);
  return new Promise((resolve, reject) => {
    const resolved = resolveStep(command, args, { platform: run.platform, env: run.env, dirs: gitUsrBin(run.platform), isFile: run.exec.isFile });
    if (resolved instanceof Error) {
      reject(resolved);
      return;
    }
    const options = { env: { ...run.env, ...resolved.env }, cwd: run.cwd, signal: run.signal, maxBuffer: RUN_OUTPUT_MAX, windowsVerbatimArguments: resolved.windowsVerbatimArguments };
    run.exec.execFile(resolved.file, resolved.args, options, (err, stdout, stderr) => {
      if (stderr.trim() !== '') job.log.push(stderr.trimEnd());
      if (err) reject(stepError(command, err));
      else resolve(stdout);
    });
  });
}

class EditorInstaller implements Installer {
  private readonly running = new Map<string, Running>();
  private readonly failed = new Map<string, { version: string; step: string; log: string }>();
  private readonly deps: InstallerDeps;
  private readonly registries: Registries;
  private readonly arch: Arch;
  private readonly platform: NodeJS.Platform;
  private readonly exec: StepExec;
  private readonly disk: InstallDisk;
  private readonly paths: Machine['paths'];

  constructor(deps: InstallerDeps) {
    this.deps = deps;
    this.registries = deps.registries ?? REGISTRIES;
    this.arch = deps.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64');
    this.platform = deps.platform ?? process.platform;
    this.exec = deps.exec ?? NODE_EXEC;
    this.disk = deps.disk ?? HOST_DISK;
    this.paths = deps.paths ?? path;
  }

  private env(): NodeJS.ProcessEnv { return this.deps.env?.() ?? process.env; }

  async servers(): Promise<EditorInstalls['servers']> {
    const servers = await Promise.all(SERVER_IDS.map(async (id) => [id, await this.listed({ kind: 'server', id })] as const));
    return Object.fromEntries(servers) as Record<ServerId, InstallState>;
  }

  async installs(): Promise<EditorInstalls> {
    const [servers, syntaxes] = await Promise.all([this.servers(), Promise.all(SYNTAX_IDS.map(async (id) => [id, await this.listed({ kind: 'syntax', id })] as const))]);
    return { servers, syntaxes: Object.fromEntries(syntaxes) as Record<SyntaxId, InstallState> };
  }

  // A listed item: an installed one gains the latest version, looked up within LATEST_CAP_MS
  private async listed(target: InstallTarget): Promise<InstallState> {
    const state = await this.stateOf(target);
    if (state.state !== 'installed' || isSystem(target)) return state; // the SDK updates itself: no latest to look up
    const latest = await withCap(latestOf(target, this.registries, this.arch, this.platform, AbortSignal.timeout(LATEST_CAP_MS)).then((l) => l.version), LATEST_CAP_MS);
    return latest === undefined ? state : { ...state, latest };
  }

  // What an item is now: installing, a missing tool, a failure, installed, else absent
  private async stateOf(target: InstallTarget): Promise<InstallState> {
    if (target.kind === 'server') {
      const def = serverDef(target.id);
      if (def.install === 'system') return systemState(def.source, this.env(), this.platform, this.exec, this.disk);
    }
    const run = this.running.get(keyOf(target));
    if (run) return run.percent === undefined ? { state: 'installing' } : { state: 'installing', percent: run.percent };
    const tool = await this.missingTool(target);
    if (tool !== undefined) return { state: 'requires', tool };
    const failure = this.failedState(target);
    if (failure) return failure;
    const installed = await readInstalled(this.deps.home, target, this.disk, this.paths);
    return installed ? { state: 'installed', version: installed.version } : { state: 'absent' };
  }

  private async missingTool(target: InstallTarget): Promise<string | undefined> {
    if (target.kind !== 'server') return undefined;
    const path = this.env().PATH ?? '';
    const def = serverDef(target.id);
    const unpack = this.deps.usesOwnTools === true ? unpackTool(def, this.arch, this.platform) : undefined;
    for (const tool of [...requiredTools(def), ...(unpack === undefined ? [] : [unpack])]) {
      if ((await findOnPath(this.disk, tool, path, { platform: this.platform, isFile: this.exec.isFile })) === undefined) return tool;
    }
    return undefined;
  }

  async act(target: InstallTarget, action: InstallAction): Promise<ActOutcome> {
    if (isSystem(target) && (action === 'install' || action === 'update')) return { status: 409, message: `${target.id} comes with its SDK: nothing to install` };
    if (action === 'install' || action === 'update') return this.start(target);
    if (action === 'cancel') this.running.get(keyOf(target))?.controller.abort();
    if (action === 'remove') await this.remove(target);
    return this.answer(target, 200);
  }

  private async answer(target: InstallTarget, status: 200 | 202): Promise<ActOutcome> {
    const state = await this.stateOf(target);
    this.report(target, state);
    return { status, state };
  }

  // The item's slot: while it is held no other install starts, and a remove waits for its end
  private hold(key: string): { controller: AbortController; end: () => void } {
    const controller = new AbortController();
    let end = (): void => undefined;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    this.running.set(key, { controller, ended });
    return { controller, end };
  }

  // One install per item: the running entry is set before any await, so a second request meets it
  private async start(target: InstallTarget): Promise<ActOutcome> {
    const refused = this.deps.refusal?.(target);
    if (refused !== undefined) return { status: 409, message: refused };
    const key = keyOf(target);
    if (this.running.has(key)) return { status: 409, message: `${target.id} is already installing` };
    const { controller, end } = this.hold(key);
    if ((await this.missingTool(target)) !== undefined) {
      this.running.delete(key);
      end();
      return this.answer(target, 200);
    }
    this.failed.delete(key);
    void this.job(target, controller).finally(end);
    return this.answer(target, 202);
  }

  private async remove(target: InstallTarget): Promise<void> {
    const key = keyOf(target);
    // a cancelled job past its last step still swaps its folder in, and would bring the item back (#1346)
    for (let run = this.running.get(key); run !== undefined; run = this.running.get(key)) {
      run.controller.abort();
      await run.ended;
    }
    const { end } = this.hold(key);
    try {
      this.failed.delete(key);
      const dir = editorDir(this.deps.home, target, this.paths);
      await this.disk.rm(dir, REMOVE);
      // the record first: without it a folder that cannot go is never taken for an install
      await Promise.all((await leftoversOf(this.disk, this.paths, dir)).map(async (folder) => {
        await this.disk.rm(this.paths.join(folder, INSTALLED), REMOVE);
        await removeLeftover(this.disk, folder);
      }));
    } finally {
      this.running.delete(key);
      end();
    }
  }

  private progress(target: InstallTarget, percent: number): void {
    const run = this.running.get(keyOf(target));
    if (run === undefined || run.percent === percent) return;
    this.running.set(keyOf(target), { ...run, percent });
    this.deps.onState({ ...target, state: { state: 'installing', percent } } as InstallerEvent);
  }

  private report(target: InstallTarget, state: InstallState): void {
    this.deps.onState({ ...target, state } as InstallerEvent);
  }

  private async job(target: InstallTarget, controller: AbortController): Promise<void> {
    const dir = editorDir(this.deps.home, target, this.paths);
    const tmp = this.paths.join(this.paths.dirname(dir), `.${target.id}.tmp-${randomBytes(4).toString('hex')}`);
    const job: Job = { log: [], step: 'lookup', version: '' };
    let isMachineGone = false;
    let ending: InstallState = { state: 'absent' }; // what a machine that is gone is reported with
    try {
      await settleLeftovers(this.disk, this.paths, dir);
      const latest = await latestOf(target, this.registries, this.arch, this.platform, controller.signal);
      job.version = latest.version;
      await this.disk.mkdir(tmp, { recursive: true });
      const version = await this.step(target, latest, this.context(target, tmp, controller.signal, job));
      job.step = 'move';
      await this.disk.writeFile(this.paths.join(tmp, INSTALLED), JSON.stringify({ version, installedAt: new Date().toISOString() } satisfies InstalledFile));
      await this.deps.beforeSwap?.(target);
      isMachineGone = await swapInto(this.disk, tmp, dir);
      ending = { state: 'installed', version };
    } catch (err) {
      const line = err instanceof Error ? err.message : String(err);
      // before the cleanup, which can fail too
      if (!controller.signal.aborted) this.failed.set(keyOf(target), { version: job.version, step: job.step, log: [...job.log, line].join('\n') });
      isMachineGone = isUnavailable(err);
      if (!isMachineGone) await this.disk.rm(tmp, REMOVE).catch((failure: unknown) => { isMachineGone = isUnavailable(failure); });
    } finally {
      this.running.delete(keyOf(target));
      // A machine that is gone is not asked again (#1346): any call would wake a distro the user has just shut down. Known limit: one shut down
      // while no call was pending, between two of a download's batches, is started again by the job's next call
      if (isMachineGone) this.report(target, this.failedState(target) ?? ending);
      // this chain is voided: a throw here (the state read) would be an unhandled rejection
      else await this.answer(target, 200).catch(() => undefined);
    }
  }

  private failedState(target: InstallTarget): InstallState | undefined {
    const failure = this.failed.get(keyOf(target));
    return failure && { state: 'failed', ...failure };
  }

  private context(target: InstallTarget, tmp: string, signal: AbortSignal, job: Job): StepContext {
    return {
      tmp, arch: this.arch, platform: this.platform, env: this.env(), disk: this.disk, paths: this.paths, usesOwnTools: this.deps.usesOwnTools === true,
      run: (command, args, options = {}) => runStep(command, args, { env: options.env ?? this.env(), cwd: options.cwd, signal, platform: this.platform, exec: this.exec }, job),
      download: (url, file) => { job.step = 'download'; return download(url, () => this.disk.sink(file), signal, (percent) => this.progress(target, percent), this.deps.downloads); },
    };
  }

  private step(target: InstallTarget, latest: Latest, ctx: StepContext): Promise<string> {
    if (target.kind === 'syntax') return openVsxStep(latest, ctx);
    const def = serverDef(target.id);
    if (def.install === 'npm') return npmStep(def, ctx);
    return def.install === 'toolchain' ? toolchainStep(def, latest, ctx) : githubStep(def, latest, ctx);
  }
}

/** The editor's installer (#780): its state per item lives in this process, its installs on the disk. */
export const createInstaller = (deps: InstallerDeps): Installer => new EditorInstaller(deps);
