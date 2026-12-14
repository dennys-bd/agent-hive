// The update check in the viewer (#1165): only in a packaged app and while checkUpdates is on, its state sent to every main and detached
// window, read and acted on through two IPC channels, and one line of the menu bar menu. Electron only as types, so node:test drives it
// with fakes; main.ts only calls it, past its 400 lines.
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import type { UpdateState } from './types.js';
import { t } from './ui/i18n.js';
import { createUpdateCheck, type Fetch, isReleaseUrl, parseRepository, type Repository, type UpdateCheck, UPDATE_INTERVAL_MS } from './update.js';
import type { IpcSender, WindowScope } from './window-ipc.js';

export const UPDATE_CHANNEL = 'window:update';
const NONE: UpdateState = { kind: 'none' };

export interface ViewerUpdatesDeps {
  isPackaged: boolean; // app.isPackaged: a checkout and the CLI never check
  readPackage(): Promise<unknown>; // the packaged package.json, parsed: its repository is the one source of owner and name (decision 3)
  current: string; // app.getVersion()
  fetch: Fetch;
  log(line: string): void; // homeLog's error: hive.log
  broadcast(state: UpdateState): void;
  openExternal(url: string): Promise<void>; // shell.openExternal
}

export interface ViewerUpdates {
  state(): UpdateState;
  apply(isOn: boolean): Promise<void>; // the settings as read: starts the check when it turned on, stops it when off, else nothing
  openRelease(): Promise<void>; // rejects when no release is available
}

interface Built { check: UpdateCheck; repository: Repository }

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
}

// The page's getter and action (node 3's design): shared, since a detached window loads the same preload. The page sends no URL
export function registerUpdateIpc({ handle, senderWindow, updates }: UpdateIpcDeps): void {
  handle('window:updateState', (event) => {
    senderWindow(event, 'shared');
    return updates.state();
  });
  handle('window:openRelease', async (event) => {
    senderWindow(event, 'shared');
    await updates.openRelease();
  });
}

/** The menu bar menu's line (#1165): one enabled line naming the version, above Show Hive, only while a newer release is available. */
export function updateItems(state: UpdateState, open: () => void): MenuItemConstructorOptions[] {
  return state.kind === 'available' ? [{ label: t('main.updateAvailable', { version: state.version }), click: () => open() }] : [];
}
