// How to install what one machine lacks, on the tour's first step (#1343): the command its installs route answers (#1337, #1338), shown as text
// for the user to copy, and the tool's page. A distro that was not read says why instead.
import { useEffect, useState } from 'react';
import { GIT_FOR_WINDOWS_URL } from '../../../git-for-windows';
import { LOCAL_MACHINE, type MachineStatus } from '../../../types';
import { WINGET } from '../../../winget';
import { nameOf, shownLack } from '@/components/tour/tool-rows';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { getJson } from '@/lib/api';
import type { ToolId } from '@/lib/machine-facts';
import { distroOf, machineProblems } from '@/lib/machines';
import { toast } from '@/lib/toast';

interface Install { tool: ToolId; command?: string } // what both routes answer of a tool
interface InstallBlockProps { text: string; command?: string; url?: string }

export function InstallBlock({ text, command, url }: InstallBlockProps) {
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span>{text}</span>
      {command !== undefined && <code className="wrap-anywhere whitespace-pre-wrap rounded bg-muted px-1.5 py-1 font-mono">{command}</code>}
      {url !== undefined && (
        <Button type="button" variant="link" size="xs" className="h-auto self-start p-0" onClick={() => window.open(url, '_blank', 'noreferrer')}>
          {url === GIT_FOR_WINDOWS_URL ? new URL(url).host : t('tour.tools.page')}
        </Button>
      )}
    </div>
  );
}

// Asked again whenever the machine is read again: a check hands over a new object
function useInstalls(machine: MachineStatus, isAsked: boolean): readonly Install[] {
  const [installs, setInstalls] = useState<readonly Install[]>([]);
  useEffect(() => {
    if (!isAsked) return undefined;
    let isLive = true;
    getJson<{ installs?: unknown }>(`/machines/${encodeURIComponent(machine.id)}/installs`).then((answer) => {
      if (!Array.isArray(answer.installs)) throw new Error('malformed answer');
      if (isLive) setInstalls(answer.installs as Install[]);
    }).catch(() => {
      if (!isLive) return;
      setInstalls([]); // an older read's command would hide the link
      toast.error(t('settings.workspaces.machineCheckFailed'));
    });
    return () => { isLive = false; };
  }, [machine, isAsked]);
  return installs;
}

function toolName(id: ToolId, isLocal: boolean): string {
  if (id === 'node') return 'Node 24';
  return isLocal && id === 'git' ? WINGET.git.name : nameOf(id);
}

function textOf(machine: MachineStatus, id: ToolId, { isOnly, hasCommand }: { isOnly: boolean; hasCommand: boolean }): string {
  const isLocal = machine.id === LOCAL_MACHINE;
  const name = toolName(id, isLocal);
  if (isOnly) return t(id === 'git' ? 'tour.tools.install.git' : 'tour.tools.install', { name });
  if (isLocal) return t('tour.tools.install.windows', { name });
  return t(hasCommand ? 'tour.tools.install.distroCommand' : 'tour.tools.install.distro', { distro: distroOf(machine.id), name });
}

interface MachineGuidanceProps { machine: MachineStatus; hasWinget: boolean; isOnly?: boolean } // isOnly: the one list, which names no machine

export function MachineGuidance({ machine, hasWinget, isOnly = false }: MachineGuidanceProps) {
  const lack = shownLack(machine);
  const isLocal = machine.id === LOCAL_MACHINE;
  const canRun = !isLocal || hasWinget; // the Windows commands are winget's
  const installs = useInstalls(machine, lack !== undefined && canRun);
  if (lack === undefined) {
    if (machine.tools !== undefined || machine.agents !== undefined) return null;
    return machineProblems(machine).map(({ key, vars }) => <p key={key} className="text-xs">{t(key, vars)}</p>);
  }
  const command = canRun ? installs.find((install) => install.tool === lack.what)?.command : undefined;
  return <InstallBlock text={textOf(machine, lack.what, { isOnly, hasCommand: command !== undefined })} command={command} url={isLocal || command === undefined ? lack.url : undefined} />;
}
