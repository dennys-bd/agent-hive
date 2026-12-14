// The update check in the viewer (#1165): only in a packaged app and while checkUpdates is on, its state sent to every main and detached
// window, read and acted on through two IPC channels, and one line of the menu bar menu. Electron only as types, so node:test drives it
// with fakes; main.ts only calls it, past its 400 lines.
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import { isAppImage } from './daemon-appimage.js';
import type { UpdateState } from './types.js';
import { t } from './ui/i18n.js';
import { createUpdateCheck, type Fetch, isReleaseUrl, parseRepository, type Repository, type UpdateCheck, UPDATE_INTERVAL_MS } from './update.js';
import { type CancelToken, createElectronUpdate, type InstallableCheck, type Updater } from './update-electron.js';
import type { IpcSender, WindowScope } from './window-ipc.js';

export const UPDATE_CHANNEL = 'window:update';
const NONE: UpdateState = { kind: 'none' };

/** What main.ts's dynamic import of electron-updater answers (#1166). */
export interface LoadedUpdater { updater: Updater; newToken(): CancelToken }

export interface ViewerUpdatesDeps {
  isPackaged: boolean; // app.isPackaged: a checkout and the CLI never check
  readPackage(): Promise<unknown>; // the packaged package.json, parsed: its repository is the one source of owner and name (decision 3)
  current: string; // app.getVersion()
  fetch: Fetch;
  log(line: string): void; // homeLog's error: hive.log
  broadcast(state: UpdateState): void;
  openExternal(url: string): Promise<void>; // shell.openExternal
  platform: NodeJS.Platform; // #1166: process.platform, read at main.ts's call site
  env: NodeJS.ProcessEnv; // process.env: APPIMAGE and APPDIR tell an AppImage
  loadUpdater(): Promise<LoadedUpdater>; // called only where electron-updater is the source
}

export interface ViewerUpdates {
  state(): UpdateState;
  apply(isOn: boolean): Promise<void>; // the settings as read: starts the check when it turned on, stops it when off, else nothing
  openRelease(): Promise<void>; // rejects when no release is available
  install(): void; // #1166: throws unless electron-updater is the source and its update is ready; stops nothing itself
}

interface Built { check: UpdateCheck; repository: Repository; installable?: InstallableCheck }

// #1166: electron-updater serves the NSIS install and an AppImage, which it needs APPIMAGE for; elsewhere (macOS, a Linux run that is no
// AppImage) #1165's check and its link stay
const usesElectronUpdater = ({ platform, env }: ViewerUpdatesDeps): boolean => platform === 'win32' || isAppImage(platform, env);

// An electron-updater that fails to load leaves #1165's check, which still links the release
async function electronSource(deps: ViewerUpdatesDeps, repository: Repository): Promise<InstallableCheck | undefined> {
  try {
    const { updater, newToken } = await deps.loadUpdater();
    return createElectronUpdate({ updater, newToken, repository, log: deps.log, onChange: deps.broadcast, intervalMs: UPDATE_INTERVAL_MS });
  } catch (err) {
    deps.log(`update: electron-updater: ${(err as Error).message}`);
    return undefined;
  }
}

// The repository once, at the first on: a package that names none is logged once and the check stays off
async function buildCheck(deps: ViewerUpdatesDeps): Promise<Built | undefined> {
  let pkg: unknown;
  try {
    pkg = await deps.readPackage();
  } catch (err) {
    deps.log(`update: package.json: ${(err as Error).message}`);
    return undefined;
  }
  const repository = parseRepository((pkg as { repository?: unknown } | null)?.repository);
  if (repository === undefined) {
    deps.log('update: package.json names no github:<owner>/<name> repository');
    return undefined;
  }
  if (usesElectronUpdater(deps)) {
    const electron = await electronSource(deps, repository);
    if (electron !== undefined) return { check: electron, repository, installable: electron };
  }
  const check = createUpdateCheck({ fetch: deps.fetch, current: deps.current, repository, log: deps.log, onChange: deps.broadcast, intervalMs: UPDATE_INTERVAL_MS });
  return { check, repository };
}

export function createViewerUpdates(deps: ViewerUpdatesDeps): ViewerUpdates {
  let built: Built | undefined;
  let building: Promise<Built | undefined> | undefined; // one read of the package: an off and an on during it must not build a second check
  let isOn = false;
  const state = (): UpdateState => built?.check.state() ?? NONE;
  return {
    state,
    apply: async (wantsOn) => {
      if (!deps.isPackaged || wantsOn === isOn) return;
      isOn = wantsOn;
      if (!wantsOn) {
        built?.check.stop(); // off: no request and nothing shown
        return;
      }
      building ??= buildCheck(deps);
      built = await building;
      if (isOn) await built?.check.start(); // turned off again while the package was read: nothing starts
    },
    // Checked again here, though the check only keeps such URLs: main is the one place that hands a URL to the OS
    openRelease: async () => {
      const current = state();
      if (current.kind !== 'available' || built === undefined || !isReleaseUrl(current.url, built.repository)) throw new Error('no release to open');
      await deps.openExternal(current.url);
    },
    install: () => {
      if (built?.installable === undefined) throw new Error('no update to install');
      built.installable.install(); // throws unless ready
    },
  };
}

/** A main window and its detached windows, as main.ts's mainWindows holds them. */
export interface UpdateTarget {
  win: { isDestroyed(): boolean; webContents: { send(channel: string, ...args: unknown[]): void } };
  detached: { send(channel: string, value: unknown): void };
}

export function sendUpdate(windows: Iterable<UpdateTarget>, state: UpdateState): void {
  for (const { win, detached } of windows) {
    if (!win.isDestroyed()) win.webContents.send(UPDATE_CHANNEL, state); // a window closing meanwhile must not cut the others off
    detached.send(UPDATE_CHANNEL, state);
  }
}

export interface UpdateIpcDeps {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void; // ipcMain.handle
  senderWindow(event: IpcSender, scope: WindowScope): unknown; // window-ipc.ts's: throws for a page that is not ours
  updates: Pick<ViewerUpdates, 'state' | 'openRelease'>;
  installUpdate(): Promise<void>; // #1166: main.ts's stop, then the install
}

// The page's getter and action (node 3's design): shared, since a detached window loads the same preload. The page sends no URL
export function registerUpdateIpc({ handle, senderWindow, updates, installUpdate }: UpdateIpcDeps): void {
  handle('window:updateState', (event) => {
    senderWindow(event, 'shared');
    return updates.state();
  });
  handle('window:openRelease', async (event) => {
    senderWindow(event, 'shared');
    await updates.openRelease();
  });
  // #1166: checked before main's stop, so a page can never start a Quit's confirm and stop with nothing to install
  handle('window:installUpdate', async (event) => {
    senderWindow(event, 'shared');
    if (updates.state().kind !== 'ready') throw new Error('no update ready to install');
    await installUpdate();
  });
}

/** The menu bar menu's line (#1165, #1166), above Show Hive: available opens the release, downloading is disabled, ready installs. */
export function updateItems(state: UpdateState, open: () => void, install: () => void): MenuItemConstructorOptions[] {
  switch (state.kind) {
    case 'available':
      return [{ label: t('main.updateAvailable', { version: state.version }), click: () => open() }];
    case 'downloading': {
      const label = state.percent === undefined
        ? t('main.updateDownloading', { version: state.version })
        : t('main.updateDownloadingPercent', { version: state.version, percent: state.percent });
      return [{ label, enabled: false }];
    }
    case 'ready':
      return [{ label: t('main.updateReady', { version: state.version }), click: () => install() }];
    default:
      return [];
  }
}
