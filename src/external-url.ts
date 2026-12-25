// Which links may leave the app for the OS (#780): a language server's hover is a new source of links, and shell.openExternal hands any
// scheme to the system (file:, a custom app's handler), so only these open.
import type { Logger } from './log.js';

const OPENABLE = new Set(['http:', 'https:', 'mailto:']);

export function isOpenableExternal(url: string): boolean {
  try {
    return OPENABLE.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** The two things the guard sets on a window's webContents; no Electron import, so node:test covers it. */
export interface LinkContents {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
  on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): unknown;
}

/** Links leave the app: a window request or a navigation off `origin` opens in the default browser. A page that never navigates gives its own
 * URL as `origin`. */
export function guardLinks(contents: LinkContents, origin: string, openExternal: (url: string) => Promise<void>, log: Pick<Logger, 'error'>): void {
  const open = (url: string): void => {
    if (!isOpenableExternal(url)) {
      log.error('a link with a scheme that is not http, https or mailto was not opened'); // never the URL
      return;
    }
    void openExternal(url).catch((err: Error) => log.error(`openExternal failed: ${err.message}`)); // never the URL
  };
  contents.setWindowOpenHandler(({ url }) => {
    open(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${origin}/`)) return;
    event.preventDefault();
    open(url);
  });
}
