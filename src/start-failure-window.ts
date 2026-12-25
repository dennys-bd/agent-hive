// The window of a start that failed (#1321), in place of the system's error box, which holds no link and no try again. Its page loads from
// disk: no daemon is there to serve it. Electron and the viewer's parts come in, so node:test covers the order.
import type { BrowserWindowConstructorOptions } from 'electron';
import { fileURLToPath } from 'node:url';
import type { DaemonBootError } from './daemon.js';
import type { LinkContents } from './external-url.js';
import type { Logger } from './log.js';
import { causeOf } from './start-failure.js';
import type { FailureView } from './start-failure-view.js';
import type { Language } from './types.js';
import type { ResolvedTheme } from './ui/lib/theme.js';
import { WINDOW_BACKGROUND } from './window-options.js';

const PRELOAD = fileURLToPath(new URL('./start-failure-preload.cjs', import.meta.url)); // tsc's CommonJS output of start-failure-preload.cts
const WIDTH = 520;
const HEIGHT = 400;

/** What the window uses of a BrowserWindow. */
export interface FailureBrowserWindow {
  webContents: LinkContents & { send(channel: string, view: FailureView): void };
  loadURL(url: string): Promise<void>;
  show(): void;
  focus(): void;
  isMinimized(): boolean;
  restore(): void;
  close(): void;
  destroy(): void;
  on(event: 'closed', listener: () => void): unknown;
}

/** What a handler reads of an IpcMainInvokeEvent. */
export interface FailureCall { sender: unknown; senderFrame: { url: string } | null }

export interface StartFailureDeps {
  page: URL; // the built start-failure.html
  look(): { theme: ResolvedTheme; language: Language }; // read as the window opens
  build(options: BrowserWindowConstructorOptions): FailureBrowserWindow;
  handle(channel: string, listener: (event: FailureCall) => unknown): void;
  guardLinks(contents: LinkContents, origin: string): void;
  readLines(): string[];
  retry(): Promise<void>; // shows a new failure or closes this window by itself; never rejects
  openFile(file: 'log' | 'config'): Promise<boolean>;
  showBox(message: string): void; // the system's error box, for a page that did not load
  onClosed(): void;
  log: Pick<Logger, 'error'>;
}

export interface StartFailureWindow { show(err: DaemonBootError): void; close(): void; isOpen(): boolean }

type Open = { win: FailureBrowserWindow; url: string };

// A page that did not load: the system's box says the reason instead, and no empty window is left behind
function loadFailed(deps: StartFailureDeps, win: FailureBrowserWindow, message: string, err: Error): void {
  deps.log.error(`start failure window: ${err.message}`);
  deps.showBox(message);
  win.destroy();
}

function buildWindow(deps: StartFailureDeps): Open {
  const { theme, language } = deps.look();
  const url = `${deps.page.href}?${new URLSearchParams({ theme, language })}`;
  const win = deps.build({
    width: WIDTH, height: HEIGHT, useContentSize: true, resizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: WINDOW_BACKGROUND[theme], webPreferences: { preload: PRELOAD },
  });
  deps.guardLinks(win.webContents, url); // the page's own URL: nothing it holds navigates, a dropped file included
  return { win, url };
}

// Only the open window's own page is answered
function answerPage(deps: StartFailureDeps, current: () => Open | undefined, runs: Record<string, () => unknown>): void {
  for (const [name, run] of Object.entries(runs)) {
    const channel = `startFailure:${name}`;
    deps.handle(channel, ({ sender, senderFrame }) => {
      const open = current();
      if (open === undefined || sender !== open.win.webContents || senderFrame?.url !== open.url) throw new Error(`${channel} refused`);
      return run();
    });
  }
}

export function createStartFailureWindow(deps: StartFailureDeps): StartFailureWindow {
  let open: Open | undefined;
  let view: FailureView | undefined;

  const change = (next: FailureView): void => {
    view = next;
    open?.win.webContents.send('startFailure:changed', next);
  };

  const retry = async (): Promise<void> => {
    if (view === undefined || view.isRetrying) return;
    change({ ...view, isRetrying: true });
    await deps.retry();
    // A try that ended with an error of another kind, or with none, left the view as it was
    if (view?.isRetrying) change({ ...view, isRetrying: false });
  };

  const openWindow = (message: string): void => {
    const built = buildWindow(deps);
    const { win, url } = built;
    open = built;
    win.on('closed', () => {
      if (open?.win !== win) return;
      open = undefined;
      view = undefined;
      deps.onClosed();
    });
    win.loadURL(url).catch((err: Error) => {
      if (open?.win === win) loadFailed(deps, win, message, err); // else closed while it loaded, which is what aborted the load
    });
  };

  answerPage(deps, () => open, {
    view: () => view,
    retry,
    openLog: () => deps.openFile('log'),
    openConfig: () => deps.openFile('config'),
    close: () => open?.win.close(),
  });

  return {
    show: (err) => {
      change({ cause: causeOf(err), lines: deps.readLines(), isRetrying: false });
      if (open === undefined) return openWindow(err.message);
      if (open.win.isMinimized()) open.win.restore();
      open.win.show();
      open.win.focus();
    },
    close: () => open?.win.close(),
    isOpen: () => open !== undefined,
  };
}
