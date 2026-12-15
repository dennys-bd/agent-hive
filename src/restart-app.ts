// The whole app's restart (#937), what the Developer Tools permission needs: it reaches only an app opened after the switch went on, so the
// tray's Restart (the daemon alone) does not bring it. Electron's app.relaunch does not either: macOS sees no app behind a relaunched
// process. Opening the bundle again does. Electron only as types, so node:test drives it with fakes.
import type { IpcMainInvokeEvent } from 'electron';
import { openAppCommand, type PlatformCommand } from './platform-commands.js';
import type { ViewerStop } from './viewer-stop.js';
import type { IpcSender, WindowScope } from './window-ipc.js';

export interface AppRestartDeps {
  isPackaged: boolean; // app.isPackaged: a checkout has no bundle of its own to open
  platform: NodeJS.Platform;
  bundle: string; // the .app folder
  stop: Pick<ViewerStop, 'run'>; // main.ts's: the confirm, the detached windows, the daemon
  releaseLock(): void; // the new instance takes the single-instance lock, or it would quit in favour of this one
  takeLock(): void;
  run(command: PlatformCommand): Promise<unknown>;
  quit(): void; // a quit that passes before-quit: the daemon is already down
  startDaemon(): Promise<void>; // main.ts's restartDaemon
  report(err: Error): void; // main.ts's reportError: the daemon's return reloads the page, so a toast there would be lost
}

/** Stops the Hive, opens the app again and quits this instance. false when the user cancelled; rejects when it could not restart, with the
 *  daemon brought back when it was already stopped. */
export function createAppRestart(deps: AppRestartDeps): () => Promise<boolean> {
  async function reopen(): Promise<void> {
    deps.releaseLock();
    try {
      await deps.run(openAppCommand(deps.platform, deps.bundle));
    } catch (err) {
      deps.takeLock();
      deps.report(err as Error);
      await deps.startDaemon().catch(deps.report); // told on its own, so it does not replace why the app did not open
      throw err;
    }
    deps.quit();
  }
  return async () => {
    if (!deps.isPackaged || deps.platform !== 'darwin') throw new Error('only the packaged macOS app restarts itself');
    return deps.stop.run('restart', reopen);
  };
}

export interface RestartIpcDeps {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void; // ipcMain.handle
  senderWindow(event: IpcSender, scope: WindowScope): unknown; // window-ipc.ts's: throws for a page that is not ours
  restart(): Promise<boolean>;
}

// The card's "restart the Hive": a main window's page only, since a detached window shows neither the tour nor Settings
export function registerRestartIpc({ handle, senderWindow, restart }: RestartIpcDeps): void {
  handle('window:restartApp', (event) => {
    senderWindow(event, 'main');
    return restart();
  });
}
