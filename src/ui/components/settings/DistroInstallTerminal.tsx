import { useCallback, useEffect, useRef, useState } from 'react';
import { PtyTab } from '@/components/PtyTab';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { sendJson } from '@/lib/api';
import { distroOf } from '@/lib/machines';
import { refusalToast } from '@/lib/refusal-toast';
import type { MachineId } from '../../../types.js';

const HTTP_NOT_FOUND = 404;
interface DistroInstallTerminalProps { ptyId: string; machine: MachineId; fontFamily: string; onExit?(): void; onClose(): void }

/** The terminal of a distro's install (#1338, #1340), for any screen that opens one; keyed by its ptyId. Closing it ends the install while
 *  it runs. An unmount ends nothing: a POST for the same tool answers the same terminal. */
export function DistroInstallTerminal({ ptyId, machine, fontFamily, onExit, onClose }: DistroInstallTerminalProps) {
  const [isExited, setExited] = useState(false);
  const [isClosing, setClosing] = useState(false);
  const latestExit = useRef(onExit);
  useEffect(() => { latestExit.current = onExit; }, [onExit]);
  // one identity for the whole mount: PtyTab opens its socket again on a new onExit
  const exited = useCallback(() => { setExited(true); latestExit.current?.(); }, []);
  const distro = distroOf(machine);
  const close = async (): Promise<void> => {
    if (isExited) { onClose(); return; }
    setClosing(true);
    try {
      await sendJson('DELETE', `/machines/${encodeURIComponent(machine)}/installs`);
    } catch (err) {
      if ((err as { status?: number }).status !== HTTP_NOT_FOUND) { // 404: it ended meanwhile
        refusalToast(err as Error);
        setClosing(false);
        return;
      }
    }
    onClose();
  };
  return (
    <div className="flex flex-col gap-2">
      {/* a flex column with a height of its own: PtyTab fills it, and never fits a view of no height */}
      <div className="flex h-[260px] min-w-0 flex-col overflow-hidden rounded-md border bg-background">
        <PtyTab tab={{ ptyId, kind: 'terminal', title: distro }} label={t('settings.machines.terminal', { distro })} active fileLinks={false} fontFamily={fontFamily} onExit={exited} />
      </div>
      <Button type="button" variant="outline" size="sm" className="self-end" disabled={isClosing} onClick={() => void close()}>{t('settings.machines.closeTerminal')}</Button>
    </div>
  );
}
