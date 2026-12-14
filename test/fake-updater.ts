import { EventEmitter } from 'node:events';
import type { CancelToken, Updater } from '../src/update-electron.js';

export interface FakeToken extends CancelToken { isCancelled: boolean }

export function fakeToken(): FakeToken {
  const token = { isCancelled: false, cancel: (): void => { token.isCancelled = true; } };
  return token;
}

/** electron-updater's autoUpdater as update-electron.ts drives it (#1166): events emitted by hand, each download settled by hand. */
export class FakeUpdater extends EventEmitter implements Updater {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  logger: unknown = 'console';
  checks = 0;
  checkAnswer: () => Promise<unknown> = () => Promise.resolve(null);
  tokens: CancelToken[] = [];
  installs: [boolean, boolean][] = [];
  installError: Error | undefined;
  private settle: { resolve(): void; reject(err: Error): void } | undefined;

  checkForUpdates(): Promise<unknown> {
    this.checks += 1;
    return this.checkAnswer();
  }

  downloadUpdate(token: CancelToken): Promise<unknown> {
    this.tokens.push(token);
    return new Promise((resolve, reject) => {
      this.settle = { resolve: () => resolve([]), reject };
    });
  }

  finishDownload(): void {
    this.settle?.resolve();
  }

  failDownload(message: string): void {
    this.settle?.reject(new Error(message));
  }

  // BaseUpdater.install never throws: a refused install is an error event dispatched during the call
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void {
    this.installs.push([isSilent, isForceRunAfter]);
    if (this.installError !== undefined) this.emit('error', this.installError);
  }
}
