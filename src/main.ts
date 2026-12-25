import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, type BaseWindow, BrowserWindow, clipboard, dialog, ipcMain, Menu, type MenuItemConstructorOptions, type NativeImage, nativeImage, nativeTheme, screen, session, shell, Tray } from 'electron';
import { appMenuTemplate } from './app-menu.js';
import { CONFIG_FILE, loadConfigIfPresent } from './config.js';
import { configuredTheme, DaemonBootError, type DaemonAddress, type DaemonStatus, daemonStatus, ensureDaemon, ourDaemon, livePtys, readHiveLog, setSignal, stopDaemon, workToStop } from './daemon.js';
import { type DetachedWindows, registerDetachIpc } from './detach-ipc.js';
import { type FrameKeySettings, forwardFrameKeys } from './frame-keys.js';
import { createDetachedWindowsFor, externalLinksToBrowser, runWindowBuilder, WINDOW_PRELOAD } from './detached-window.js';
import { windowChromeOptions } from './window-options.js';
import type { ResolvedTheme } from './ui/lib/theme.js';
import { hiveHome } from './home.js';
import { languageFrom } from './language.js';
import { guardUnsavedEdits } from './main-window-guards.js';
import { type MainWindowBounds, readMainWindowBounds, writeMainWindowBounds } from './main-window-bounds.js';
import { createNotifier } from './notify-viewer.js';
import { hasOpenWork } from './open-work.js';
import { effectiveBindings } from './shortcuts.js';
import { signalItems, trayIconFile, type TraySignal, watchSignal } from './tray-signal.js';
import { METER_HEIGHT, METER_WIDTH, meterBitmap, usageItems } from './tray-usage.js';
import { type LivePty, type Shortcuts, type Signal, VIEWER_DEFAULTS, type ViewerSettings } from './types.js'; // ViewerSettings, VIEWER_DEFAULTS: the onClose setting (#513)
import { LOCALE, type MessageKey, setLanguage, t } from './ui/i18n.js';
import { boxText, menuLabel } from './ui/lib/open-work-text.js';
import type { MeterBand } from './ui/lib/usage.js';
import { readPackage } from './update-package.js';
import { createViewerUpdates, registerUpdateIpc, sendUpdate, updateItems } from './update-viewer.js';
import { createViewerAuth } from './viewer-auth.js';
import { createViewerStop } from './viewer-stop.js';
import { createAppRestart, registerRestartIpc } from './restart-app.js';
import { createExec } from './exec-path.js';
import { createRunHiveWindows, registerRunHiveIpc } from './run-hive-window.js';
import { type MainWindow, registerWindowIpc } from './window-ipc.js';
import { homeLog } from './home-log.js';
import { startLoginPath } from './login-path.js';
import { isAppImage } from './daemon-appimage.js';
import { guardLinks } from './external-url.js';
import { LOG_FILE } from './log.js';
import { causeOf, failureLines } from './start-failure.js';
import { createStartFailureWindow } from './start-failure-window.js';
import { createStartHive } from './start-hive.js';
import { causeLine } from './ui/lib/start-failure-text.js';

const APP_NAME = 'Agent Hive';
const DETACHED_BOUNDS_FILE = 'detached-window-bounds.json'; // under userData: where the last detached window closed (#552; not terminal-bounds.json, not migrated)
const MAIN_WINDOW_BOUNDS_FILE = 'main-window-bounds.json'; // under userData; the main window's own, next to the detached windows' (#398)
// runs from dist/src/main.js; the asset is not copied by the build, the preload is tsc's CommonJS output of window-preload.cts
const ICON = fileURLToPath(new URL('../../assets/icon.png', import.meta.url));
const trayAsset = (file: string): string => fileURLToPath(new URL(`../../assets/${file}`, import.meta.url));
// the no-signal tray image of this platform (#191, #648): trayTemplate on macOS, which tints it; the coloured comb on Windows. Others sit next to it
const TRAY_ICON = trayAsset(trayIconFile(undefined, false, process.platform));
// the menu's worker dots (#192), in the main window's status colors and not template images; Electron loads dot-<status>@2x.png next to each.
// createFromPath never throws: a file that fails to load is an empty image, which dotFor leaves out of its line.
const dotIcon = (status: Exclude<LivePty['status'], 'terminal'>): NativeImage =>
  nativeImage.createFromPath(fileURLToPath(new URL(`../../assets/dot-${status}.png`, import.meta.url)));
const DOT_ICONS: Record<Exclude<LivePty['status'], 'terminal'>, NativeImage> = { working: dotIcon('working'), waiting: dotIcon('waiting'), approval: dotIcon('approval'), backoff: dotIcon('backoff') }; // #805
// the Quit and Restart dialogs' buttons (#193, #194): the verb first; Cancel is the default and what Esc picks
const CONFIRM_BUTTON = 0;
const CANCEL_BUTTON = 1;
// the menu's first line (#194), in the Hive's language (#242), and the cut of the reason line under it: a native menu line does not wrap
const STATUS_KEYS: Record<DaemonStatus['state'], MessageKey> = {
  running: 'main.status.running', setup: 'main.status.setup', stopped: 'main.status.stopped', blocked: 'main.status.blocked',
};
// the Quit and Restart dialogs' text and verb (#193, #194); the list of what the stop ends goes under the text (#1201)
const STOP_TEXT: Record<'quit' | 'restart', { message: MessageKey; verb: MessageKey }> = {
  quit: { message: 'main.confirm.quit', verb: 'main.quit' },
  restart: { message: 'main.confirm.restart', verb: 'main.restart' },
};
const STOP_TEXT_WIDTH = 420; // macOS only: its box is narrow by default and would wrap most lines of the list
const REASON_MAX = 80;
const log = homeLog(); // #742: the main process's errors reach hive.log, not only a terminal it was started from
const applyLoginPath = startLoginPath((line) => log.error(line)); // #1163: read at module load, applied before ensureDaemon
// #1321: every start of the viewer, one at a time. A daemon started here resolves the system language as the viewer does (#242)
const startHive = createStartHive({
  ensure: async (pending) => {
    await applyLoginPath();
    return ensureDaemon(hiveHome(), app.getLocale(), pending);
  },
});
// #1161: Ubuntu 24.04 restricts unprivileged user namespaces and an AppImage cannot carry a SUID chrome-sandbox, so Chromium refuses to start.
// The renderer only loads the Hive's own UI from 127.0.0.1 and sends external links to the browser; everywhere else keeps the sandbox.
// A switch only counts when appended before ready.
if (isAppImage(process.platform, process.env)) app.commandLine.appendSwitch('no-sandbox');

const mainWindows = new Map<number, MainWindow>();

// #1165: the update check, packaged only and while checkUpdates is on (applySettings turns it on and off); its state reaches every main
// and detached window. The repository is the packaged package.json's, read at the first on
const updates = createViewerUpdates({
  isPackaged: app.isPackaged,
  readPackage: () => readPackage(app.getAppPath()),
  current: app.getVersion(),
  fetch: (url, init) => fetch(url, init),
  log: (line) => log.error(line),
  broadcast: (state) => sendUpdate(mainWindows.values(), state),
  openExternal: (url) => shell.openExternal(url),
  platform: process.platform,
  env: process.env,
  // #1166: imported only when the viewer picks electron-updater (packaged, on Windows or an AppImage), never on macOS or in a checkout.
  // CommonJS whose autoUpdater is a getter export: ESM reaches it through default, which is module.exports
  loadUpdater: async () => {
    const { default: electronUpdater } = await import('electron-updater');
    return { updater: electronUpdater.autoUpdater, newToken: () => new electronUpdater.CancellationToken() };
  },
});

// A benchmark run's own Hive (#1084): windows apart from mainWindows, so closeOtherPorts never closes them, each on a session of its own
// holding only the cookie the open route set
const runWindows = createRunHiveWindows({
  build: runWindowBuilder({ theme: windowTheme, frameKeys: frameKeySettings, log }), jar: () => session.defaultSession.cookies, log,
});

// The main window's cookie (#467): the probed secret as a cookie of the daemon's port, set before any page of that daemon loads, once every
// window of another port is closed and its cookie removed. The session is read lazily: it exists only after app ready.
const { authorize, secretOf } = createViewerAuth(() => session.defaultSession.cookies, closeOtherPorts);

// authorize's first step (#467): the main windows of other ports and their detached windows go at once. destroy, not close: close is async and
// its handler may cancel it, while the page must stop before the new cookie is set; the bounds of a main window on a dead port are not kept.
function closeOtherPorts(port: number): void {
  for (const [other, mainWindow] of [...mainWindows]) {
    if (other === port) continue;
    mainWindows.delete(other);
    mainWindow.detached.closeAll();
    mainWindow.win.destroy();
  }
}

// A main window already open on the daemon's port whose daemon has a new secret (a Restart, or `hive stop` then `hive`): the cookie is set again
// and the page reloaded, since its EventSource, refused with 403, never retries (#467)
async function refreshMainWindow(daemon: DaemonAddress): Promise<void> {
  if (await authorize(daemon)) mainWindows.get(daemon.port)?.win.webContents.reload();
}

// A main window open on a port the daemon left moves to its new one (#466); on its port, or with none open, the cookie is set again (#467)
async function followMainWindow(daemon: DaemonAddress): Promise<void> {
  if (mainWindows.size > 0 && !mainWindows.has(daemon.port)) await showMainWindow(daemon);
  else await refreshMainWindow(daemon);
}

// before ready so userData lives under "Agent Hive" instead of Electron's default dir;
// unpackaged, macOS still takes the Dock label from Electron's Info.plist, only the icon is ours
app.setName(APP_NAME);

// A HIVE_HOME viewer (#310) gets its own userData, next to that home: sharing the installed one's would make the single-instance
// lock and the window bounds files collide with the real Hive instead of running a test one beside it.
if (process.env.HIVE_HOME) app.setPath('userData', join(hiveHome(), 'electron'));

// The main window of one daemon plus its detached windows (#252). Closing the main window closes them (the runs go on in the daemon)
// and, when it was the last main window, the Dock icon: with onClose menuBar the viewer stays there (#191); with onClose quit closing the last
// main window is a quit (#513). A detached window never outlives its main window, so "a window is open" and "a main window is open" are the same thing.
// The saved theme resolved for a window about to open (#296, #648): system reads nativeTheme, truthful because the Hive never sets its themeSource.
function windowTheme(): ResolvedTheme {
  const theme = configuredTheme(hiveHome());
  const dark = theme === 'system' ? nativeTheme.shouldUseDarkColors : theme === 'dark';
  return dark ? 'dark' : 'light';
}

// #227: below this the footer's last step (handoff §6) stops fitting the usual content; a saved rectangle narrower than it is widened by Electron
const MIN_WIDTH = 960;

// The main window's close while it has detached windows (#552): each goes first with a plain close, which its own unsaved-edits dialog may
// keep; the main window closes again once every one went, and stays when one was kept. A quit that went through already destroyed them.
function closesDetachedFirst(event: { preventDefault(): void }, win: BrowserWindow, detached: DetachedWindows): boolean {
  if (quitting || detached.size() === 0) return false;
  event.preventDefault();
  void detached.closeWithMain().then((isClosed) => {
    if (isClosed && !win.isDestroyed()) win.close(); // its own close handler (#513, #398) runs as today
  });
  return true;
}

// Registered, not loaded: showMainWindow loads it once the port's cookie is in (#467)
function openMainWindow(port: number, bounds: MainWindowBounds): BrowserWindow {
  const origin = `http://127.0.0.1:${port}`;
  const { maximized, fullScreen, ...rect } = bounds;
  // The native title bar is hidden (#533): the header draws it (on Windows the caption buttons sit over its right end, #648), with the traffic lights centred in its 44px and inside its 84px left inset (#295: 12px in full screen, where macOS hides them).
  // fullscreen only when true: an explicit false makes the window not fullscreenable on macOS (the green light's +, no full screen key, #585)
  const win = new BrowserWindow({
    ...rect, ...(fullScreen ? { fullscreen: true } : {}), minWidth: MIN_WIDTH, ...windowChromeOptions(process.platform, windowTheme()), webPreferences: { preload: WINDOW_PRELOAD },
  });
  if (process.platform === 'win32') win.setMenuBarVisibility(false); // #648: hidden, not auto-hidden, so Alt cannot bring it back; its accelerators stay
  if (maximized && !fullScreen) win.maximize();
  const detached = createDetachedWindowsFor({ port: () => port, boundsFile: join(app.getPath('userData'), DETACHED_BOUNDS_FILE), theme: windowTheme, frameKeys: frameKeySettings, secretOf, ...detach.mainWindowDeps(win), onOpenTask: openTaskOn(win), log });
  mainWindows.set(port, { win, detached });
  showDock();
  // With onClose quit (#513) the last main window's close goes through before-quit like Cmd+Q: the settings decide whether the Hive stops,
  // and a Cancel in the warning keeps this window open. Its size, position and state are stored regardless (#398), the pre-maximize /
  // pre-fullscreen rectangle so a plain move or resize next time returns there; several main windows open, the last close wins.
  win.on('close', (event) => {
    if (closesDetachedFirst(event, win, detached)) return;
    const mainWindowBoundsFile = join(app.getPath('userData'), MAIN_WINDOW_BOUNDS_FILE);
    const stored: MainWindowBounds = { ...win.getNormalBounds(), maximized: win.isMaximized(), fullScreen: win.isFullScreen() };
    try {
      writeMainWindowBounds(mainWindowBoundsFile, stored);
    } catch (err) {
      log.error(`main window bounds failed: ${(err as Error).message}`); // a failed save never blocks the close
    }
    if (quitting || settings.onClose === 'menuBar' || mainWindows.size > 1) return;
    event.preventDefault();
    setImmediate(() => app.quit()); // out of this handler: the quit closes this very window
  });
  win.on('closed', () => {
    if (mainWindows.get(port)?.win !== win) return; // destroyed by closeOtherPorts, which already let its windows go
    mainWindows.delete(port);
    detached.closeAll();
    whenNoMainWindow();
  });
  // #295: the header drops the window buttons' inset in full screen, where macOS hides them; the page asks window:isFullScreen at load
  win.on('enter-full-screen', () => win.webContents.send('window:fullScreen', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullScreen', false));
  guardUnsavedEdits(win);
  externalLinksToBrowser(win, origin, log);
  forwardFrameKeys(win.webContents, frameKeySettings); // #906: the design and diagram panes' keys
  return win;
}

function focusWindow(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function setDockIcon(): void {
  try {
    app.dock?.setIcon(ICON);
  } catch (err) {
    // a bad icon file is not worth refusing to start
    log.error(`dock icon failed: ${(err as Error).message}`);
  }
}

// The Dock icon shows only while a main window is open (#191). One that was hidden can come back with Electron's default image,
// so ours is set again once it is shown.
function showDock(): void {
  void app.dock?.show().then(setDockIcon, (err: Error) => log.error(`dock show failed: ${err.message}`));
}

// The menu bar icon (#191), with the effective signal's badge while the daemon streams one (#196), and its menu (#193): the Hive's status
// (#194), the signal radios and the running workers while it runs (#196, #192), then Show Hive, Settings…, Restart and Quit, while the
// onClose is menuBar (#513). The menu is built at every click: a native menu cannot change while it is open. The tray lives in module
// scope because a Tray that gets garbage-collected takes its icon with it.
let tray: Tray | undefined;
// The signal /events last reported (#196), undefined with none; the stream runs from ready whatever onClose says (#199).
let latestSignal: TraySignal | undefined;

function createTray(): void {
  try {
    tray = new Tray(TRAY_ICON);
  } catch (err) {
    // a bad icon file is not worth refusing to start: without a tray the viewer quits with its last main window, as before #191
    log.error(`menu bar icon failed: ${(err as Error).message}`);
    return;
  }
  tray.setToolTip(APP_NAME);
  const show = (): void => void showMenu().catch(reportError);
  tray.on('click', process.platform === 'win32' ? (): void => void open().catch(reportError) : show); // #648: Windows' left click opens the Hive, the right shows the menu; macOS shows the menu on both
  tray.on('right-click', show);
  paintTray(); // the stream runs from ready (#199): a new icon starts on the signal it already has
  nativeTheme.on('updated', paintTray); // the bar went light or dark: the badged comb swaps its ink
}

// The tray's /events connect (#196, #466, #467): our daemon's port and secret, probed together at every connect; the main window follows them.
// No daemon: nothing is authorized.
async function followDaemon(): Promise<DaemonAddress | undefined> {
  const daemon = await ourDaemon(hiveHome());
  if (daemon !== undefined) await followMainWindow(daemon);
  return daemon;
}

// Whether a main window has the focus (#199): then the user already sees the card change, and no notification shows
function isMainFocused(): boolean {
  const focused = BrowserWindow.getFocusedWindow();
  return [...mainWindows.values()].some((m) => m.win === focused);
}

// The daemon's /events from ready to quit (#196, #199): the badge's signal while the icon exists, and the notifications whatever onClose
// says. The address is read at every connect (#466, #467): a moved daemon is followed, a new secret re-authorizes the main window.
function watchDaemon(): void {
  const notify = createNotifier({ enabled: () => settings.notifications, isMainFocused, onClick: (taskId) => void showWorker({ taskId }).catch(reportError), log });
  watchSignal(followDaemon, (signal) => {
    latestSignal = signal;
    paintTray();
  }, log, notify);
}

// The icon for the signal and the bar (#196): the badged comb in black for a light bar and white for a dark one; with no signal the
// template, which macOS tints by itself. createFromPath never throws: a file that fails to load is an empty image, and TRAY_ICON stands in.
function paintTray(): void {
  if (!tray) return; // the stream runs without the icon too (#199)
  const image = nativeImage.createFromPath(trayAsset(trayIconFile(latestSignal, nativeTheme.shouldUseDarkColors, process.platform)));
  tray?.setImage(image.isEmpty() ? TRAY_ICON : image);
}

// The icon goes (#513), and with it the appearance listener (#196); the stream goes on for the notifications (#199).
function destroyTray(): void {
  nativeTheme.removeListener('updated', paintTray);
  tray?.destroy();
  tray = undefined;
}

// Quitting stops the Hive first (#193). `quitting` lets the second pass of before-quit through once the daemon is down.
let quitting = false;

// The last error the viewer saw from a start, a stop or a Restart (#194): the menu's reason line until a start succeeds.
let lastError: string | undefined;

// Quit, Restart and "restart to update" (#193, #194, #1166): one order and one guard, in viewer-stop.ts; a second one meanwhile is ignored
const viewerStop = createViewerStop({
  confirm: confirmStop,
  closeDetached: closeDetachedWindows,
  stopDaemon: async () => {
    await stopDaemon(hiveHome());
  },
});

// The viewer's settings (#513), cached: the main window's close handler decides synchronously, so it cannot read the file. With no file, or one
// that does not parse (the daemon's settings form shows why), the viewer behaves as with the menu bar on: the icon stays a way back. English
// until whenReady's loadSettings (app.getLocale() needs ready), i18n's own default: nothing is shown before it.
let settings: ViewerSettings = { ...VIEWER_DEFAULTS, language: 'en' };
// The user's shortcut changes (#449), read with the settings: Close takes its accelerator from them (Settings… carries the fixed Cmd+,,
// #481). {} (every default) while no config parses. Kept apart from ViewerSettings, which the settings form shares, since only the menu reads it.
let shortcuts: Shortcuts = {};
// #906: what forwardFrameKeys reads at each key of a focused frame, the main window's and its detached windows'
function frameKeySettings(): FrameKeySettings {
  return { shortcuts, isMac: process.platform === 'darwin' };
}

// The effective language (#242): the config's, else the system's as macOS reports it for the app, with or without LANG. The daemon the
// viewer starts gets that same locale (ensureDaemon), so the main window and the menus agree.
async function loadSettings(): Promise<void> {
  const system = languageFrom(app.getLocale());
  try {
    const config = await loadConfigIfPresent(hiveHome());
    settings = config
      ? { onClose: config.onClose, notifications: config.notifications, checkUpdates: config.checkUpdates, language: config.language ?? system }
      : { ...VIEWER_DEFAULTS, language: system };
    shortcuts = config?.shortcuts ?? {};
  } catch (err) {
    log.error(`settings: ${(err as Error).message}`);
    // a read that fails mid-save must not turn back on the kinds the user switched off (#199): the last read's stand, the defaults before one
    settings = { ...VIEWER_DEFAULTS, notifications: settings.notifications, checkUpdates: settings.checkUpdates, language: system };
    shortcuts = {};
  }
  setLanguage(settings.language);
}

// Window → Fechar and Cmd+W (#358): a Hive page is asked, a main window's (#612) or a detached window's (#552), since only the page knows
// where its focus is; it closes a tab or does nothing, never the window. Any other window just closes.
function closeFocused(win: BaseWindow | undefined): void {
  if (win instanceof BrowserWindow && [...mainWindows.values()].some((m) => m.win === win || m.detached.owns(win.webContents))) win.webContents.send('window:close');
  else win?.close();
}

// The menu bar icon follows the setting (#513): created when it is on and missing, gone at once when it is off. The application menu is
// rebuilt in the language loadSettings just set (#242); the menu bar menu is built at every click, so it follows at its next opening.
function applySettings(): void {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(() => void showSettings().catch(reportError), closeFocused, effectiveBindings(shortcuts, isMac), isMac)));
  const wantsTray = settings.onClose === 'menuBar';
  if (wantsTray && !tray) createTray();
  if (!wantsTray && tray) destroyTray();
  void updates.apply(settings.checkUpdates); // #1165: on checks at once, off hides the notice and the tray line; never rejects
}

// No main window left: with the menu bar icon the viewer stays there without a Dock icon. Without it, the last main window's close already went through
// before-quit (#513), so this quit only runs when a main window went away some other way (an error box, a tray that failed to load), and it quits
// alone: an error box here must not loop through quitHive. Nor while the start failure window is open (#1321): its close comes here.
function whenNoMainWindow(): void {
  if (mainWindows.size > 0 || startFailure.isOpen()) return;
  if (tray) {
    app.dock?.hide();
    return;
  }
  if (viewerStop.isStopping()) return; // a Quit in flight finishes the job through quitHive
  quitting = true;
  app.quit();
}

// The main window of the daemon ensureDaemon answered (#466): focused when it is open; otherwise opened, and authorize closes the main windows on
// another port with their detached windows (a Restart, or a Show Hive after the daemon moved: that origin is dead). The new window is
// registered first, so the main windows never empty into a quit (#198), and loads only after the old ones are gone and its cookie is set (#467):
// GET /, its assets, /events and the pty socket all carry it.
async function showMainWindow(daemon: DaemonAddress): Promise<BrowserWindow> {
  const bounds = await readMainWindowBounds(join(app.getPath('userData'), MAIN_WINDOW_BOUNDS_FILE), screen.getAllDisplays().map((d) => d.workArea));
  const existing = mainWindows.get(daemon.port); // after the await: the tray's followDaemon may have opened it meanwhile
  if (existing) {
    await refreshMainWindow(daemon); // a daemon restarted behind this window (#467)
    focusWindow(existing.win);
    return existing.win;
  }
  const win = openMainWindow(daemon.port, bounds);
  await authorize(daemon).catch((err: unknown) => {
    win.destroy(); // no blank window left behind; reportError shows why
    throw err;
  });
  win.loadURL(`http://127.0.0.1:${daemon.port}/`).catch((err: Error) => dialog.showErrorBox(APP_NAME, err.message));
  return win;
}

// A start after a failed one may run on a hive.config.json just fixed (#1321): whatever the viewer read of the broken one is read again
async function startSucceeded(): Promise<void> {
  if (lastError === undefined) return;
  lastError = undefined;
  await loadSettings();
  applySettings();
}

// Both entry points, the first launch (ready) and every later one (second-instance): the daemon of the home is found or started, then the
// main window of its port is focused or opened. The viewer names no repo (#202): the settings form's folder field does. The main window is
// returned for a worker line (#192) to ask for its panel.
async function open(): Promise<BrowserWindow> {
  const daemon = await startHive();
  await startSucceeded();
  const win = await showMainWindow(daemon);
  startFailure.close(); // #1321: after the main window exists, so the viewer never runs out of windows in between
  return win;
}

// A daemon that did not start opens the start failure window (#1321), its cause kept as the menu's reason (#194); any other error, a box.
// The viewer stays in the menu bar, where Show Hive or Restart retries (#191); without a main window there is no Dock icon to keep.
function reportError(err: Error): void {
  if (err instanceof DaemonBootError) {
    lastError = causeLine(causeOf(err));
    startFailure.show(err);
    return;
  }
  lastError = err.message;
  dialog.showErrorBox(APP_NAME, err.message);
  whenNoMainWindow();
}

// Quit and Restart ask only when a stop would end something (#193, #194), and list it: the work by activity, then the experiments (#1201).
// The system's own box: it must work with no main window open, or with one that hangs. The text is in the Hive's language (#242).
async function confirmStop(action: 'quit' | 'restart'): Promise<boolean> {
  const work = await workToStop(hiveHome());
  if (work !== 'unknown' && !hasOpenWork(work)) return true;
  const { message, verb } = STOP_TEXT[action];
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: t(message),
    detail: work === 'unknown' ? t('main.confirm.unknown') : boxText(work),
    textWidth: STOP_TEXT_WIDTH,
    buttons: [t(verb), t('main.cancel')],
    defaultId: CANCEL_BUTTON,
    cancelId: CANCEL_BUTTON,
  });
  return response === CONFIRM_BUTTON;
}

// A quit's or a Restart's detached windows close plainly first, after the confirm and before the stop (#552): a Cancel in one's
// unsaved-edits dialog stops it there, so it never leaves a viewer over a stopped daemon
async function closeDetachedWindows(): Promise<boolean> {
  const closed = await Promise.all([...mainWindows.values()].map(({ detached }) => detached.closeWithMain()));
  return closed.every(Boolean);
}

// The menu's Quit and Cmd+Q (#193): what `hive stop` does, then the viewer goes. A daemon that is down, or a port that is not ours, has
// nothing to stop (#466). A failed count or stop rejects to reportError and the viewer stays: quitting anyway would leave a daemon the user
// believes is stopped.
async function quitHive(): Promise<void> {
  await viewerStop.run('quit', () => {
    quitting = true;
    app.quit();
  });
}

// A start after a stop: Restart's second half (#194), and what a failed install falls back to (#1166). A main window open on a port the
// daemon left moves to the new one (#466).
async function restartDaemon(): Promise<void> {
  const daemon = await startHive();
  await startSucceeded();
  await followMainWindow(daemon); // none open, none opened
  startFailure.close();
}

// The menu's Restart (#194): Quit's confirm and stop, then a start; the viewer stays. A failure rejects to reportError, which keeps it as the
// menu's reason.
async function restartHive(): Promise<void> {
  await viewerStop.run('restart', restartDaemon);
}

// "restart to update" (#1166): Quit's confirm and stop, then the install; never while the daemon runs, since on Windows it holds the very
// .exe the installer replaces. quitting is set first: electron-updater's own app.quit() must pass before-quit. An install that throws
// brings the daemon back, as Restart does, and the notice stays ready.
async function installUpdate(): Promise<void> {
  await viewerStop.run('quit', async () => {
    quitting = true;
    try {
      updates.install();
    } catch (err) {
      quitting = false;
      log.error(`update: install: ${(err as Error).message}`);
      await restartDaemon();
    }
  });
}

// The Developer Tools card's restart (#937): the whole app, not only the daemon as the menu's Restart
const execTool = createExec({ platform: process.platform, env: process.env, dirsFor: () => [] });
const restartApp = createAppRestart({
  isPackaged: app.isPackaged,
  platform: process.platform,
  bundle: join(app.getPath('exe'), '..', '..', '..'), // <bundle>/Contents/MacOS/<exe>
  stop: viewerStop,
  releaseLock: () => app.releaseSingleInstanceLock(),
  takeLock: () => void app.requestSingleInstanceLock(),
  run: ([file, args]) => execTool(file, [...args]),
  quit: () => {
    quitting = true;
    app.quit();
  },
  startDaemon: restartDaemon,
  report: reportError,
});

// The menu (#197 over #196, #194, #192 and #193): the Hive's status, its reason when it is not running; while it runs, the signal radios
// (once the stream has one), the plan lines (once a reading has arrived) and the worker lines; the update line while a newer release is
// available (#1165); then Show Hive, Settings…, Restart and Quit.
// It always opens: whatever keeps the Hive from answering shows as the status, and Show Hive or Restart brings it back.
async function showMenu(): Promise<void> {
  const status = await daemonStatus(hiveHome()); // never rejects
  const running = status.state === 'running';
  const showHive = (): void => void open().catch(reportError);
  const signal = running && latestSignal ? signalItems(latestSignal, pickSignal) : [];
  const usage = running ? usageItems(latestSignal?.rateLimits, Date.now(), LOCALE[settings.language], meterIcon, showHive) : [];
  const workers = running ? await workerLines() : [];
  tray?.popUpContextMenu(Menu.buildFromTemplate([
    ...statusLines(status),
    { type: 'separator' },
    ...signal,
    ...usage,
    ...workers,
    ...updateItems(updates.state(), () => void updates.openRelease().catch(reportError), () => void installUpdate().catch(reportError)), // #1165, #1166
    { label: t('main.showHive'), click: showHive },
    { label: t('main.settings'), click: () => void showSettings().catch(reportError) },
    { label: t('main.restart'), click: () => void restartHive().catch(reportError) },
    { type: 'separator' },
    { label: t('main.quit'), click: () => app.quit() },
  ]));
}

// A signal radio (#196): the daemon's state is the one source of truth, so the badge and the radios change when /events reports it
function pickSignal(signal: Signal): void {
  void setSignal(hiveHome(), signal).catch(reportError);
}

// The status line and, when the Hive is not running, the reason: the viewer's own last error first, then what the daemon or its log says
function statusLines(status: DaemonStatus): MenuItemConstructorOptions[] {
  const line: MenuItemConstructorOptions = { label: t(STATUS_KEYS[status.state]), enabled: false };
  const reason = status.state === 'running' ? undefined : lastError ?? status.reason;
  return reason ? [line, { label: menuLine(reason), enabled: false }] : [line];
}

// A reason as one menu line: its first line, cut to 80 characters. The full text is in the start failure window or the error box of Show Hive or Restart.
function menuLine(text: string): string {
  const first = text.split('\n')[0];
  return first.length > REASON_MAX ? `${first.slice(0, REASON_MAX - 1)}…` : first;
}

// A line per running worker, in footer order (#192), or the no-workers line; then a separator. A list that fails is logged and left out.
async function workerLines(): Promise<MenuItemConstructorOptions[]> {
  const workers = await livePtys(hiveHome()).catch((err: Error): LivePty[] => {
    log.error(`worker list failed: ${err.message}`);
    return [];
  });
  const lines: MenuItemConstructorOptions[] = workers.length === 0
    ? [{ label: t('main.noWorkers'), enabled: false }]
    : workers.map((w) => ({ label: menuLabel(w.label), icon: dotFor(w.status), click: () => void showWorker(w).catch(reportError) }));
  return [...lines, { type: 'separator' }];
}

// A line's dot, or none: a terminal (it has no status to show, #283), an image that failed to load, or a status this build does not know
function dotFor(status: LivePty['status']): NativeImage | undefined {
  const image: NativeImage | undefined = status === 'terminal' ? undefined : DOT_ICONS[status];
  return image && !image.isEmpty() ? image : undefined;
}

// A plan line's bar (#197): drawn at 1x with a 2x representation, so it stays sharp on Retina. An image that comes out empty gives none, and
// the line shows no icon, as dotFor does.
function meterIcon(percent: number, band: MeterBand): NativeImage | undefined {
  const image = nativeImage.createFromBitmap(meterBitmap(percent, band, 1), { width: METER_WIDTH, height: METER_HEIGHT });
  image.addRepresentation({ scaleFactor: 2, width: METER_WIDTH * 2, height: METER_HEIGHT * 2, buffer: meterBitmap(percent, band, 2) });
  return image.isEmpty() ? undefined : image;
}

// A window:select payload (#192, #195), sent once the page has loaded: a page still loading gets it on did-finish-load; the preload
// holds it until the page subscribes, so a page that has not subscribed yet still gets it too.
function sendToMainWindow(webContents: BrowserWindow['webContents'], payload: unknown): void {
  const select = (): void => webContents.send('window:select', payload);
  if (webContents.isLoading()) webContents.once('did-finish-load', select);
  else select();
}

// A task reference clicked in one of a main window's detached windows (#588): that main window comes forward and opens the task's panel, as a worker
// line does (#192, #283)
function openTaskOn(win: BrowserWindow): (taskId: string) => void {
  return (taskId) => {
    focusWindow(win);
    sendToMainWindow(win.webContents, { taskId });
  };
}

// A worker line (#192): the main window is focused or opened as Show Hive does, then asked for that task's panel (#283: the Worker tab is gone). A
// workspace's shell (#292) has no task: the main window only. A notification's click (#199) comes here too.
async function showWorker({ taskId }: Pick<LivePty, 'taskId'>): Promise<void> {
  const { webContents } = await open();
  if (taskId !== undefined) sendToMainWindow(webContents, { taskId });
}

// The menu's Settings… (#195): the main window is focused or opened as Show Hive does, then asked to switch to the settings form.
async function showSettings(): Promise<void> {
  const { webContents } = await open();
  sendToMainWindow(webContents, { view: 'settings' });
}

// The IPC both kinds of page share, with its sender check (#552): in window-ipc.ts
const senderWindow = registerWindowIpc({
  handle: (channel, listener) => ipcMain.handle(channel, listener),
  on: (channel, listener) => ipcMain.on(channel, listener),
  platform: process.platform,
  mainWindows,
  fromWebContents: (webContents) => BrowserWindow.fromWebContents(webContents),
  dialog,
  clipboard,
  settingsChanged: async () => {
    await loadSettings();
    applySettings();
  },
});

// A center tab as a window of its own and back (#552): the handlers live in detach-ipc.ts
const detach = registerDetachIpc({ handle: (channel, listener) => ipcMain.handle(channel, listener), on: (channel, listener) => ipcMain.on(channel, listener), senderWindow });

// abrir on a run (#1084): a main window's page, or one of its detached windows', asks for the run's window; the checks live in run-hive-window.ts
registerRunHiveIpc({ handle: (channel, listener) => ipcMain.handle(channel, listener), senderWindow, mainPorts: () => mainWindows.keys(), open: (port) => runWindows.open(port) });

// The update notice's getter and action (#1165): the checks live in update-viewer.ts
registerUpdateIpc({ handle: (channel, listener) => ipcMain.handle(channel, listener), senderWindow, updates, installUpdate });

// The Developer Tools card's restart (#937): its order lives in restart-app.ts
registerRestartIpc({ handle: (channel, listener) => ipcMain.handle(channel, listener), senderWindow, restart: restartApp });

// The window of a start that failed (#1321): its order and its sender check live in start-failure-window.ts
const FAILURE_FILES = { log: LOG_FILE, config: CONFIG_FILE } as const;
const startFailure = createStartFailureWindow({
  page: new URL('./ui/start-failure.html', import.meta.url),
  look: () => ({ theme: windowTheme(), language: settings.language }),
  build: (options) => {
    const win = new BrowserWindow(options);
    if (process.platform === 'win32') win.setMenuBarVisibility(false); // #648: hidden, its accelerators stay
    showDock();
    return win;
  },
  handle: (channel, listener) => ipcMain.handle(channel, listener),
  guardLinks: (contents, origin) => guardLinks(contents, origin, (url) => shell.openExternal(url), log),
  readLines: () => failureLines(readHiveLog(hiveHome())),
  retry: () => open().then(() => undefined, reportError),
  openFile: async (file) => {
    const refused = await shell.openPath(join(hiveHome(), FAILURE_FILES[file])); // '' when it opened
    if (refused !== '') log.error(`start failure window: ${FAILURE_FILES[file]} did not open`);
    return refused === '';
  },
  showBox: (message) => dialog.showErrorBox(APP_NAME, message),
  onClosed: whenNoMainWindow,
  log,
});

if (!app.requestSingleInstanceLock()) {
  app.quit(); // the running viewer gets second-instance and opens or focuses its main window
} else {
  app.on('second-instance', () => void open().catch(reportError));
  // without a listener Electron quits once every window is closed; the viewer lives on in the menu bar (#191). With onClose quit (#513) the
  // last main window's close handler has already turned the close into a quit. Cmd+Q still quits: Electron does not emit this event
  // while a quit is in progress.
  app.on('window-all-closed', () => {});
  // Every pass but the last is held here and goes through quitHive (confirm, stop, quit): Cmd+Q and the menu's Quit (#193), and every quit
  // now goes through it (#513): the "viewer quits alone, daemon headless" path from the old both-off state is gone. A quit that goes
  // through closes every main window's detached windows first (#400), as the main window's own close does: Electron closes the windows in no set order.
  app.on('before-quit', (event) => {
    if (quitting) {
      for (const { detached } of mainWindows.values()) detached.closeAll();
      return;
    }
    event.preventDefault();
    void quitHive().catch(reportError);
  });
  app.whenReady().then(async () => {
    setDockIcon();
    await loadSettings(); // before open(): the main window's close handler reads them
    applySettings(); // the menu bar icon, only while the setting is on
    watchDaemon(); // #199: the stream outlives the icon
    return open();
  }).catch(reportError);
  // The viewer holds no process of its own: no will-quit, no close(). With onClose menuBar (#191, #513) closing the window leaves the
  // daemon up, Restart stops and starts it with the viewer staying (#194), and quitting (the menu's Quit or Cmd+Q) stops it and its workers
  // first (#193). With onClose quit closing the last window goes through before-quit like Cmd+Q, and stops the daemon too.
}
