// The tour's first step (#657): each agent, then git, gh and glab, with its version or not found, how to install what is missing, and check
// again, which runs the detection again and reloads the info, so every menu reads the new agents. On a Windows with WSL (#1343) it is a table,
// one column per machine; anywhere else one list. Nothing is required: it only reports. The design handoff of tour.hv.html is authoritative
// for both layouts.
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { type AgentAvailability, LOCAL_MACHINE, type MachineTool, type ToolAvailability } from '../../../types';
import { INSTALL, installOs } from '@/components/tour/install-guide';
import { InstallBlock, MachineGuidance } from '@/components/tour/MachineGuidance';
import { nameOf, versionOf } from '@/components/tour/tool-rows';
import { ToolsTable } from '@/components/tour/ToolsTable';
import { TourCard } from '@/components/tour/TourCard';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { columnsOf, type Found, type ToolId, unusedDefault } from '@/lib/machine-facts';
import { useMachines } from '@/lib/machines';
import { isWindows } from '@/lib/shortcut-bindings';
import { toast } from '@/lib/toast';

const WIDE_TOP = '14%'; // the wide card is taller too, so it starts higher
const NOTES = ['tour.tools.agents', 'tour.tools.git', 'tour.tools.prs'] as const;

interface Lists { agents: readonly AgentAvailability[]; tools: readonly MachineTool[] }
interface ToolsStepProps {
  label: string; style: CSSProperties; foot: ReactNode;
  agents: readonly AgentAvailability[]; tools: readonly ToolAvailability[]; // this machine's, from the info: what shows before the machines answer
  onChecked(): Promise<unknown>;
}

// The machines, the one read a default distro no workspace uses needs (GET /machines leaves it out), and check again
function useStepMachines(onChecked: () => Promise<unknown>) {
  const { machines, host, check, recheck } = useMachines();
  const [isChecking, setIsChecking] = useState(false);
  const [isRead, setIsRead] = useState(false);
  const hasAsked = useRef(false);
  const unused = machines === undefined || host.wsl !== true ? undefined : unusedDefault(machines, host);
  const readingId = !isRead && machines?.some((m) => m.id === unused && m.status === 'not_checked') ? unused : undefined;
  useEffect(() => {
    if (readingId === undefined || hasAsked.current) return;
    hasAsked.current = true; // check is new on every render, and one read is enough
    void check(readingId).finally(() => setIsRead(true));
  }, [readingId, check]);
  const checkAgain = async (): Promise<void> => {
    setIsChecking(true);
    try {
      await recheck(unused);
      await onChecked();
    } catch {
      toast.error(t('settings.workspaces.machineCheckFailed'));
    } finally {
      setIsChecking(false);
    }
  };
  return { machines, host, readingId, isBusy: isChecking || readingId !== undefined, checkAgain };
}

function statusOf({ available, version }: Found): string {
  if (!available) return t('tour.tools.missing');
  return version === undefined ? t('tour.tools.found') : t('tour.tools.version', { version: versionOf(version) });
}

function ToolsList({ agents, tools }: Lists) {
  const rows: (Found & { id: ToolId })[] = [...agents.map(({ agent, ...found }) => ({ id: agent, ...found })), ...tools.map(({ tool, ...found }) => ({ id: tool, ...found }))];
  return (
    <ul aria-label={t('tour.tools.title')} className="flex flex-col gap-1 text-[13px]">
      {rows.map((row) => <li key={row.id} className="flex justify-between gap-3"><span className="font-mono">{nameOf(row.id)}</span><span className="text-muted-foreground">{statusOf(row)}</span></li>)}
    </ul>
  );
}

// macOS and Linux: the first one missing, from the static guide
function StaticGuidance({ agents, tools }: Pick<ToolsStepProps, 'agents' | 'tools'>) {
  const os = installOs();
  const missing = agents.find((row) => !row.available)?.agent ?? tools.find((row) => !row.available)?.tool;
  if (os === undefined || missing === undefined) return null;
  const { url, commands } = INSTALL[missing];
  return <InstallBlock text={t('tour.tools.install', { name: nameOf(missing) })} command={commands[os]} url={url} />;
}

export function ToolsStep({ label, style, foot, agents, tools, onChecked }: ToolsStepProps) {
  const { machines, host, readingId, isBusy, checkAgain } = useStepMachines(onChecked);
  const hasWinget = host.winget === true;
  const again = <Button type="button" size="xs" variant="outline" className="self-start" disabled={isBusy} onClick={() => void checkAgain()}>{t(isBusy ? 'tour.tools.checking' : 'tour.tools.check')}</Button>;
  if (machines !== undefined && host.wsl === true) {
    const columns = columnsOf(machines, host);
    return (
      <TourCard label={label} style={{ ...style, top: WIDE_TOP }} isWide title={t('tour.tools.machines.title')} texts={[t('tour.tools.text')]} foot={foot}>
        <ToolsTable machines={columns} readingId={readingId} />
        <p className="text-muted-foreground text-xs">{t('tour.tools.machines.text')}</p>
        {columns.map((machine) => <MachineGuidance key={machine.id} machine={machine} hasWinget={hasWinget} />)}
        {again}
      </TourCard>
    );
  }
  const windows = host.wsl === false ? machines?.find((machine) => machine.id === LOCAL_MACHINE) : undefined;
  // on Windows the list would flash before the table, so nothing is listed until the machines answer
  const isWaiting = machines === undefined && isWindows();
  return (
    <TourCard label={label} style={style} title={t('tour.tools.title')} texts={[t('tour.tools.text')]} foot={foot}>
      {isWaiting ? <p role="status" className="text-muted-foreground text-xs">{t('tour.tools.checking')}</p> : <ToolsList agents={windows?.agents ?? agents} tools={windows?.tools ?? tools} />}
      {NOTES.map((key) => <p key={key} className="text-muted-foreground text-xs">{t(key)}</p>)}
      {windows === undefined ? <StaticGuidance agents={agents} tools={tools} /> : <MachineGuidance machine={windows} hasWinget={hasWinget} isOnly />}
      {again}
    </TourCard>
  );
}
