// The update source on Windows and the Linux AppImage (#1166): electron-updater finds, downloads and installs a newer published release.
// Free of electron and electron-updater: main.ts injects autoUpdater, so node:test drives it with an EventEmitter. The same interface as
// update.ts's check, plus install; update-viewer.ts picks one of the two.
import type { UpdateState } from './types.js';
import type { Repository, UpdateCheck } from './update.js';

const NONE: UpdateState = { kind: 'none' };

export interface CancelToken { cancel(): void }

/** The part of electron-updater's autoUpdater the source drives. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger: unknown;
  on(event: 'update-available', listener: (info: { version: string }) => void): void;
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): void;
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(token?: CancelToken): Promise<unknown>;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
}

export interface ElectronUpdateDeps {
  updater: Updater;
  newToken(): CancelToken; // new CancellationToken() from electron-updater
  repository: Repository;
  log(line: string): void;
  onChange(state: UpdateState): void; // only when the state changes
  intervalMs: number;
}

export interface InstallableCheck extends UpdateCheck {
  install(): void; // throws unless ready, or with the error electron-updater dispatched while refusing the install
}

/** The source's one mutable holder, shared by the small functions below so none passes 50 lines. */
interface Source {
  readonly deps: ElectronUpdateDeps;
  state: UpdateState;
  timer: ReturnType<typeof setInterval> | undefined;
  token: CancelToken | undefined;
  run: number; // bumped by start and stop: an event or a settlement of a run that is over sets nothing
  isActive: boolean;
  onInstallError: ((err: Error) => void) | undefined;
}

// Decision 1 of #1148 makes the tag v<version>, and electron-updater reports only the version
export const releaseUrl = ({ owner, name }: Repository, version: string): string => `https://github.com/${owner}/${name}/releases/tag/v${version}`;

const isSame = (a: UpdateState, b: UpdateState): boolean => JSON.stringify(a) === JSON.stringify(b);
const isBusy = (state: UpdateState): boolean => state.kind === 'downloading' || state.kind === 'ready';
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function setState(source: Source, next: UpdateState): void {
  if (isSame(source.state, next)) return;
  source.state = next;
  source.deps.onChange(next);
}

function startDownload(source: Source, version: string): void {
  const of = source.run;
  const url = releaseUrl(source.deps.repository, version);
  setState(source, { kind: 'available', version, url, downloadFailed: false });
  source.token = source.deps.newToken();
  setState(source, { kind: 'downloading', version, url });
  source.deps.updater.downloadUpdate(source.token).catch((err: unknown) => {
    if (of !== source.run) return; // a cancel from off, or a run that is over
    source.deps.log(`update: download: ${messageOf(err)}`);
    setState(source, { kind: 'available', version, url, downloadFailed: true });
  });
}

async function check(source: Source, of: number): Promise<void> {
  if (isBusy(source.state)) return; // a second check would start a second download of the same version
  try {
    await source.deps.updater.checkForUpdates();
  } catch (err) {
    if (of === source.run) source.deps.log(`update: ${messageOf(err)}`);
  }
}

function listen(source: Source): void {
  const { updater } = source.deps;
  updater.on('update-available', (info) => {
    if (source.isActive && !isBusy(source.state)) startDownload(source, info.version);
  });
  updater.on('download-progress', (progress) => {
    const { state } = source;
    if (source.isActive && state.kind === 'downloading') setState(source, { ...state, percent: Math.round(progress.percent) });
  });
  updater.on('update-downloaded', () => {
    const { state } = source;
    if (source.isActive && state.kind === 'downloading') setState(source, { kind: 'ready', version: state.version, url: state.url });
  });
  // A listener is required: an EventEmitter throws on an unheard emit('error'). A check's or a download's failure is read from the promise
  // that failed, once; only an install's failure comes through here
  updater.on('error', (err) => source.onInstallError?.(err));
}

function start(source: Source): Promise<void> {
  clearInterval(source.timer);
  source.run += 1;
  source.isActive = true;
  const of = source.run;
  source.timer = setInterval(() => void check(source, of), source.deps.intervalMs);
  return check(source, of);
}

function stop(source: Source): void {
  clearInterval(source.timer);
  source.timer = undefined;
  source.run += 1;
  source.isActive = false;
  source.token?.cancel(); // off means no requests (#1165): a download in flight goes too
  source.token = undefined;
  setState(source, NONE);
}

function install(source: Source): void {
  if (source.state.kind !== 'ready') throw new Error('no update ready to install');
  // BaseUpdater.install never throws: it dispatches an error event during the call and no quit follows
  const failures: Error[] = [];
  source.onInstallError = (err) => { failures.push(err); };
  try {
    source.deps.updater.quitAndInstall(true, true); // silent, then the new version starts: the NSIS build has runAfterFinish off
  } finally {
    source.onInstallError = undefined;
  }
  if (failures.length > 0) throw failures[0];
}

export function createElectronUpdate(deps: ElectronUpdateDeps): InstallableCheck {
  deps.updater.autoDownload = false; // the source downloads, with a token that turning checkUpdates off cancels
  deps.updater.autoInstallOnAppQuit = false; // decision 7 of #1148: a quit that leaves the daemon up (#513) must never install
  deps.updater.logger = null; // one hive.log line per failure, written here
  const source: Source = { deps, state: NONE, timer: undefined, token: undefined, run: 0, isActive: false, onInstallError: undefined };
  listen(source);
  return { state: () => source.state, start: () => start(source), stop: () => stop(source), install: () => install(source) };
}
