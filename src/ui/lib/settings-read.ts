// The saved settings read again for a Settings page that stays open (#1400, #1411).
import type { SettingsInfo } from '../../types.js';
import { t } from '../i18n.js';
import { getJson } from './api.js';
import { toast } from './toast.js';

/** Reads the settings into `land`. A failure shows a toast that reads again, for as long as the page is open: its save waits for the read.
 *  Returns what gives the read up and puts its toast away. */
export function readSettings(land: (info: SettingsInfo) => void): () => void {
  let isGivenUp = false;
  let failed: string | number | undefined;
  const read = (): void => {
    getJson<SettingsInfo>('/settings').then((info) => { if (!isGivenUp) land(info); }).catch((err: Error) => {
      if (isGivenUp) return;
      failed = toast.error(err.message, { action: { label: t('newWorkspace.retry'), onClick: read }, duration: Number.POSITIVE_INFINITY, closeButton: false });
    });
  };
  read();
  return () => {
    isGivenUp = true;
    if (failed !== undefined) toast.dismiss(failed);
  };
}
