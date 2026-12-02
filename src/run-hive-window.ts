// A benchmark run's own Hive in a window of its own (#1084): the main window's guard sends another origin to the default browser, which has
// no cookie, and navigating the main window would leave mainWindows keyed by a port it no longer shows. Electron and the cookie jar are
// injected, as viewer-auth.ts does, so node:test covers this without Electron.
import type { IpcMainInvokeEvent } from 'electron';
import type { Logger } from './log.js';
import { secretCookie } from './secret.js';
import type { CookieJar } from './viewer-auth.js';
import type { SenderWindow } from './window-ipc.js';

const HOST = '127.0.0.1';
const PORT_MAX = 65_535;
export const RUN_HIVE_CHANNEL = 'run-hive:open';

/** The part of a run window's BrowserWindow this needs; detached-window.ts's runWindowBuilder makes one. */
export interface RunWindow {
  focus(): void;
  reload(): void;
  load(url: string): Promise<void>; // rejects on a page that failed to load, and has destroyed the window by then
  setSecret(secret: string): Promise<void>; // the run's cookie in the window's own session, the only cookie that session holds
  onClosed(listener: () => void): void;
}

export interface RunHiveWindowDeps {
  build(port: number): RunWindow;
  jar: () => CookieJar; // a thunk: Electron's session exists only after app ready
  log: Pick<Logger, 'error'>;
}

export interface RunHiveWindows {
  /** The run's window on `port`: built and loaded, or focused, and reloaded first when the port's cookie changed since it loaded. */
  open(port: number): Promise<void>;
  /** The ports of the open run windows. */
  ports(): number[];
}

const originOf = (port: number): string => `http://${HOST}:${port}`;

export function createRunHiveWindows({ build, jar, log }: RunHiveWindowDeps): RunHiveWindows {
  // the cookie's value each window last loaded with: a new boot of the run's daemon (an ended run's abrir) means a reload
  const windows = new Map<number, { win: RunWindow; secret: string }>();
  // What the open route just set in the default session (#475): main never reads the run's hive.secret, so a reboot in between cannot pair
  // the port with another boot's secret. By name: a cookie ignores the port, so every port's cookie answers this URL. The window gets a copy
  // in its own session: in the default one each request would carry every hive_secret_<port>, the main daemon's too, to a run's port that
  // another process may hold once the run's daemon stopped.
  const cookieOf = async (port: number): Promise<string | undefined> => {
    const name = secretCookie(port);
    const found = (await jar().get({ url: originOf(port) })).find((c) => c.name === name && (c.domain === undefined || c.domain === HOST));
    return found?.value;
  };
  // Once nothing on the port needs the cookie it goes, so a later process on that port gets nothing from it
  const forget = (port: number, win: RunWindow): void => {
    if (windows.get(port)?.win !== win) return;
    windows.delete(port);
    void jar().remove(originOf(port), secretCookie(port)).catch((err: Error) => log.error(`run window cookie removal failed: ${err.message}`));
  };
  const open = async (port: number): Promise<void> => {
    const secret = await cookieOf(port);
    if (secret === undefined) throw new Error('no daemon secret for the run\'s port');
    const existing = windows.get(port);
    if (existing !== undefined) {
      if (existing.secret !== secret) {
        windows.set(port, { win: existing.win, secret });
        await existing.win.setSecret(secret);
        existing.win.reload(); // its EventSource, refused with the old secret, never retries (#467)
      }
      existing.win.focus();
      return;
    }
    // Registered before any await: a second open of the same port meanwhile finds this window and only focuses it
    const win = build(port);
    windows.set(port, { win, secret });
    win.onClosed(() => forget(port, win));
    await win.setSecret(secret);
    await win.load(`${originOf(port)}/`);
    win.focus();
  };
  return { open, ports: () => [...windows.keys()] };
}

/** The port a page asked for, when it is one a run can have: an integer in 1-65535 that no main window shows. */
export function runPortOf(port: unknown, mainPorts: Iterable<number>): number {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > PORT_MAX) throw new Error('not a port');
  if ([...mainPorts].includes(port)) throw new Error('a main window\'s port is not a run\'s');
  return port;
}

export interface RunHiveIpcDeps {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void; // ipcMain.handle
  senderWindow: SenderWindow; // window-ipc.ts's check: a main window's page or one of its detached windows', on its own port
  mainPorts(): Iterable<number>;
  open(port: number): Promise<void>;
}

// abrir on a run (#1084): only a main Hive's page may ask, so a run's page, or any other, cannot have main open an arbitrary port. A refusal
// rejects, and the page's toast shows it.
export function registerRunHiveIpc({ handle, senderWindow, mainPorts, open }: RunHiveIpcDeps): void {
  handle(RUN_HIVE_CHANNEL, async (event, port: unknown) => {
    senderWindow(event, 'shared');
    await open(runPortOf(port, mainPorts()));
  });
}
