// "How to install" on a distro's Node line (#1327): the command GET /machines/:machine/installs answers (#1338), to copy and never run from here.
import { CheckIcon, CopyIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { getJson } from '@/lib/api';
import { distroOf, isStopped } from '@/lib/machines';
import { toast } from '@/lib/toast';
import type { DistroInstall, MachineId } from '../../../types';

const COPIED_MS = 1_500;

const isNodeInstall = (entry: unknown): entry is DistroInstall => {
  if (typeof entry !== 'object' || entry === null) return false;
  const { tool, url, command } = entry as Record<string, unknown>;
  return tool === 'node' && typeof url === 'string' && (command === undefined || typeof command === 'string');
};

async function readInstall(machine: MachineId): Promise<DistroInstall> {
  const answer = await getJson<{ installs?: unknown } | null>(`/machines/${encodeURIComponent(machine)}/installs`);
  const installs: unknown = answer?.installs;
  const found: unknown = Array.isArray(installs) ? installs.find(isNodeInstall) : undefined;
  if (!isNodeInstall(found)) throw new Error('malformed answer');
  return found;
}

function Command({ command }: { command: string }) {
  const [isCopied, setIsCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return undefined;
    const timer = setTimeout(() => setIsCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const copy = (): void => void navigator.clipboard.writeText(command).then(() => setIsCopied(true), () => toast.error(t('detail.copyFailed')));
  const label = t(isCopied ? 'settings.workspaces.node.copied' : 'settings.workspaces.node.copy');
  return (
    <div className="mt-1.5 flex items-center gap-2">
      <code className="min-w-0 flex-1 rounded-sm bg-sunken px-2.5 py-1.5 font-mono text-foreground text-xs [overflow-wrap:anywhere]">{command}</code>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={copy}>{isCopied ? <CheckIcon /> : <CopyIcon />}</Button>
    </div>
  );
}

/** The button and what it opens. Each opening reads again: the distro may have been started since. */
export function NodeInstall({ machine }: { machine: MachineId }) {
  const [isOpen, setIsOpen] = useState(false);
  const [install, setInstall] = useState<DistroInstall>();
  const turn = useRef(0); // an answer of an opening already closed, or of a card gone, is dropped
  useEffect(() => () => { turn.current += 1; }, []);
  const toggle = (): void => {
    turn.current += 1;
    const mine = turn.current;
    setInstall(undefined);
    setIsOpen(!isOpen);
    if (isOpen) return;
    readInstall(machine).then(
      (found) => { if (turn.current === mine) setInstall(found); },
      (err: unknown) => {
        if (turn.current !== mine) return;
        setIsOpen(false);
        toast.error(isStopped(err) ? t('machine.status.stopped', { distro: distroOf(machine) }) : t('settings.workspaces.machineCheckFailed'));
      },
    );
  };
  return (
    <>
      <button type="button" className="text-review hover:underline" aria-expanded={isOpen} onClick={toggle}>{t('settings.workspaces.node.how')}</button>
      {install?.command !== undefined && <Command command={install.command} />}
      {install !== undefined && install.command === undefined && (
        <div className="mt-1.5"><a href={install.url} target="_blank" rel="noreferrer" className="text-review hover:underline">{t('settings.workspaces.node.page')}</a></div>
      )}
    </>
  );
}
