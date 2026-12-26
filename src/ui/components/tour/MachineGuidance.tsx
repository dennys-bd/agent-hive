// How to install what one machine lacks, on the tour's first step (#1343): the command its installs route answers (#1337, #1338), shown as text
// for the user to copy, and the tool's page. A distro that was not read says why instead.
import { CircleAlertIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GIT_FOR_WINDOWS_URL } from '../../../git-for-windows';
import { LOCAL_MACHINE, type MachineLack, type MachineStatus } from '../../../types';
import { WINGET } from '../../../winget';
import { nameOf, shownLack } from '@/components/tour/tool-rows';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { getJson } from '@/lib/api';
import type { ToolId } from '@/lib/machine-facts';
import { distroOf, type MachineProblem, machineProblems, nodeProblem } from '@/lib/machines';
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

const NEEDS_OWN: readonly string[] = ['node_missing', 'node_old', 'node_failed']; // the helper runs on the distro's own Node or not at all (#1314)

function textOf(machine: MachineStatus, { what, level }: MachineLack, { isOnly, hasCommand }: { isOnly: boolean; hasCommand: boolean }): string {
  const isLocal = machine.id === LOCAL_MACHINE;
  const name = toolName(what, isLocal);
  if (isOnly) return t(what === 'git' ? 'tour.tools.install.git' : 'tour.tools.install', { name });
  if (isLocal) return t('tour.tools.install.windows', { name });
  const distro = distroOf(machine.id);
  if (what === 'node' && level === 'optional' && !NEEDS_OWN.includes(machine.status)) return t('tour.tools.install.nodeNpm', { distro, name });
  return t(hasCommand ? 'tour.tools.install.distroCommand' : 'tour.tools.install.distro', { distro, name });
}

// Where the distro's Node is (#1314); a failure has the alert
function NodeLine({ problem }: { problem: MachineProblem }) {
  const text = t(problem.key, problem.vars);
  if (problem.isNote) return <p className="text-xs">{text}</p>;
  return <p className="flex items-start gap-1.5 text-xs"><CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" /><span>{text}</span></p>;
}

interface MachineGuidanceProps { machine: MachineStatus; hasWinget: boolean; isOnly?: boolean } // isOnly: the one list, which names no machine

export function MachineGuidance({ machine, hasWinget, isOnly = false }: MachineGuidanceProps) {
  const lack = shownLack(machine);
  const isLocal = machine.id === LOCAL_MACHINE;
  const canRun = !isLocal || hasWinget; // the Windows commands are winget's
  const installs = useInstalls(machine, lack !== undefined && canRun);
  const ofNode = isLocal ? undefined : nodeProblem(machine.status, distroOf(machine.id));
  const line = ofNode && <NodeLine problem={ofNode} />;
  if (lack === undefined) {
    if (line !== undefined) return line;
    if (machine.tools !== undefined || machine.agents !== undefined) return null;
    return machineProblems(machine).map(({ key, vars }) => <p key={key} className="text-xs">{t(key, vars)}</p>);
  }
  const command = canRun ? installs.find((install) => install.tool === lack.what)?.command : undefined;
  return (
    <>
      {line}
      <InstallBlock text={textOf(machine, lack, { isOnly, hasCommand: command !== undefined })} command={command} url={isLocal || command === undefined ? lack.url : undefined} />
    </>
  );
}
