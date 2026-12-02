import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, session, shell } from 'electron';
import { type BuildDetached, createDetachedWindows, type DetachedEvents, type DetachedWindow, type DetachedWindows, type DockTarget } from './detach-ipc.js';
import { type FrameKeySettings, forwardFrameKeys } from './frame-keys.js';
import { isOpenableExternal } from './external-url.js';
import type { Logger } from './log.js';
import { guardUnsavedEdits } from './main-window-guards.js';
import { secretCookie } from './secret.js';
import { readBounds, writeBounds } from './terminal-wire.js';
import type { RunWindow } from './run-hive-window.js';
import type { ResolvedTheme } from './ui/lib/theme.js';
import { windowChromeOptions } from './window-options.js';

// runs from dist/src/detached-window.js: tsc's CommonJS output of window-preload.cts, the one preload of both kinds of window (#552)
export const WINDOW_PRELOAD = fileURLToPath(new URL('./window-preload.cjs', import.meta.url));

/** A main window's detached windows' deps. DockTarget: onDock sends a docked tab back to this main window's page (detach-ipc.ts's mainWindowDeps). */
export interface DetachedWindowDeps extends DockTarget {
  frameKeys(): FrameKeySettings; // #906: main's cached shortcuts and the platform, read at each key a frame of this window gets
  port: () => number; // the main window's port, where the page is served; read at open time
  boundsFile: string; // <userData>/detached-window-bounds.json
  theme(): ResolvedTheme; // the saved theme resolved (#296, #648), read as each window opens: its background and, on Windows, its caption buttons
  // What the viewer set as the cookie of the main window's port (#467): the page carries that cookie. Never hive.secret read afresh: a daemon
  // that moved wrote a secret the main window's old port must not get
  secretOf(port: number): string | undefined;
  onOpenTask(taskId: string): void; // a task reference clicked in a window (#588): main brings this main window forward on the task's panel
  log: Pick<Logger, 'error'>; // #742: the main process's errors reach hive.log
}

/** Links leave the app: a window request or a navigation off `origin` opens in the default browser. The main window uses it too. */
export function externalLinksToBrowser(win: BrowserWindow, origin: string, log: Pick<Logger, 'error'>): void {
  const open = (url: string): void => {
    if (!isOpenableExternal(url)) {
      log.error('a link with a scheme that is not http, https or mailto was not opened'); // never the URL
      return;
    }
    void shell.openExternal(url).catch((err: Error) => log.error(`openExternal failed: ${err.message}`)); // never the URL
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    open(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${origin}/`)) return;
    event.preventDefault();
    open(url);
  });
}

// Every detached window stores its bounds as it goes: the next one opens there (#252, #552)
function storeBounds(win: BrowserWindow, boundsFile: string, log: Pick<Logger, 'error'>): void {
  if (win.isDestroyed()) return;
  void writeBounds(boundsFile, win.getBounds()).catch((err: Error) => log.error(`detached window bounds failed: ${err.message}`));
}

// The registry's handle on the window: destroy emits no close, and closeWindow (the page docked everything) destroys, so the bounds are
// stored there too, or a window closed with tabs in it would never move the next one
function handleOf(win: BrowserWindow, deps: DetachedWindowDeps): DetachedWindow {
  return {
    focus: () => win.focus(),
    close: () => win.close(),
    destroy: () => {
      storeBounds(win, deps.boundsFile, deps.log);
      win.destroy();
    },
    webContents: win.webContents,
  };
}

// A page that fails to load rejects: the caller's toast shows it, and no empty window is left behind
async function load(win: BrowserWindow, url: string): Promise<void> {
  await win.loadURL(url).catch((err: Error) => {
    if (!win.isDestroyed()) win.destroy(); // closeAll may have destroyed it, which is what aborted the load (#467)
    throw err;
  });
}

// The window's own events to the registry (#552): its close (which the registry may prevent), its end, the unsaved-edits dialog's Cancel,
// the bounds the next window opens at, and the full screen the page's strip reads (#295)
function wire(win: BrowserWindow, on: DetachedEvents, deps: DetachedWindowDeps): void {
  guardUnsavedEdits(win, on.kept);
  win.on('close', () => storeBounds(win, deps.boundsFile, deps.log));
  win.on('close', (event) => on.closing(event));
  win.on('closed', () => on.closed());
  win.on('enter-full-screen', () => win.webContents.send('window:fullScreen', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullScreen', false));
}

// A detached window (#552): the Hive's own page in window mode on the main window's port, with its preload, its hidden title bar and its
// background, where the last detached window closed. The title is the page's document.title (node 3); Agent Hive until it sets one.
function detachedWindows(deps: DetachedWindowDeps): BuildDetached {
  return async (activity, on) => {
    const bounds = await readBounds(deps.boundsFile);
    // the main window's cookie is already in the session: its page opened with it, and a new boot on the same port re-set it (#467)
    if (deps.secretOf(deps.port()) === undefined) throw new Error('a janela principal não tem o segredo do daemon'); // no empty window
    const win = new BrowserWindow({
      ...bounds, title: 'Agent Hive', ...windowChromeOptions(process.platform, deps.theme()), webPreferences: { preload: WINDOW_PRELOAD },
    });
    if (process.platform === 'win32') win.setMenuBarVisibility(false); // #648: a detached window never shows the menu either
    const origin = `http://127.0.0.1:${deps.port()}`;
    externalLinksToBrowser(win, origin, deps.log);
    forwardFrameKeys(win.webContents, deps.frameKeys);
    wire(win, on, deps);
    const handle = handleOf(win, deps);
    on.created(handle); // before the load: a main window going for another port destroys it now (#467)
    await load(win, `${origin}/index.html?${new URLSearchParams({ window: randomUUID(), activity })}`);
    return handle;
  };
}

/** A main window's detached windows (#552): the registry of detach-ipc.ts over the one module that builds their BrowserWindows. The logic is
 *  createDetachedWindows, tested with fakes. */
export function createDetachedWindowsFor(deps: DetachedWindowDeps): DetachedWindows {
  return createDetachedWindows({ build: detachedWindows(deps), onDock: deps.onDock, onOpenTask: deps.onOpenTask });
}

/** A run window's deps (#1084): what a main window reads as it opens. */
export interface RunWindowDeps {
  frameKeys(): FrameKeySettings;
  theme(): ResolvedTheme;
  log: Pick<Logger, 'error'>;
}

// A run's own Hive (#1084): a Hive page like any other, so the main window's chrome, preload and guards, on the run's port. Its bounds are not
// stored: the window is short-lived. The page's own IPC is refused (window-ipc.ts finds no main window for it), which every caller tolerates.
// Its session is its own and in memory (no persist: prefix): it holds only the run's cookie, so the main daemon's never reaches the run's port.
export function runWindowBuilder(deps: RunWindowDeps): (port: number) => RunWindow {
  return (port) => {
    const origin = `http://127.0.0.1:${port}`;
    const ownSession = session.fromPartition(`run-hive-${port}-${randomUUID()}`);
    const win = new BrowserWindow({
      title: 'Agent Hive', ...windowChromeOptions(process.platform, deps.theme()), webPreferences: { preload: WINDOW_PRELOAD, session: ownSession },
    });
    if (process.platform === 'win32') win.setMenuBarVisibility(false); // #648, as every Hive window
    externalLinksToBrowser(win, origin, deps.log);
    // will-navigate misses a server's redirect: a process on the port once the run's daemon stopped must not move the page off it
    win.webContents.on('will-redirect', (event, url) => {
      if (!url.startsWith(`${origin}/`)) event.preventDefault();
    });
    guardUnsavedEdits(win);
    forwardFrameKeys(win.webContents, deps.frameKeys);
    win.on('enter-full-screen', () => win.webContents.send('window:fullScreen', true)); // #295: the header's inset
    win.on('leave-full-screen', () => win.webContents.send('window:fullScreen', false));
    return {
      focus: () => {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      },
      reload: () => win.webContents.reload(),
      load: (url) => load(win, url), // a failed load destroys the window, whose closed takes its cookie
      setSecret: (secret) => ownSession.cookies.set({ url: origin, name: secretCookie(port), value: secret, httpOnly: true, sameSite: 'strict', path: '/' }),
      onClosed: (listener) => {
        win.on('closed', listener);
      },
    };
  };
}
