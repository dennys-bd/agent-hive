// The tour's first step (#657): each agent, then git, gh and glab, found with its version or not found; the install line for this OS and the
// install page of the first one missing; and check again, which runs the detection again and reloads the info, so every menu reads the new
// agents. Nothing is required: it only reports. The design handoff of tour.hv.html is authoritative for this layout.
import { useState } from 'react';
import { agentName } from '../../../agents';
import type { AgentAvailability, AgentId, ToolAvailability, ToolName } from '../../../types';
import { Button } from '@/components/ui/button';
import { INSTALL, installOs } from '@/components/tour/install-guide';
import { t } from '@/i18n';
import { postJson } from '@/lib/api';
import { toast } from '@/lib/toast';

interface Row { id: AgentId | ToolName; name: string; available: boolean; version?: string }

interface ToolsStepProps { agents: readonly AgentAvailability[]; tools: readonly ToolAvailability[]; onChecked(): Promise<unknown> }

const rowsOf = (agents: readonly AgentAvailability[], tools: readonly ToolAvailability[]): Row[] => [
  ...agents.map(({ agent, available, version }) => ({ id: agent, name: agentName(agent), available, version })),
  ...tools.map(({ tool, available, version }) => ({ id: tool, name: tool, available, version })),
];

function statusOf(row: Row): string {
  if (!row.available) return t('tour.tools.missing');
  return row.version === undefined ? t('tour.tools.found') : t('tour.tools.version', { version: row.version });
}

function Guidance({ row }: { row: Row }) {
  const guide = INSTALL[row.id];
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span>{t('tour.tools.install', { name: row.name })}</span>
      <code className="rounded bg-muted px-1.5 py-1 font-mono">{guide.commands[installOs()]}</code>
      <Button type="button" variant="link" size="xs" className="h-auto self-start p-0" onClick={() => window.open(guide.url, '_blank', 'noreferrer')}>{t('tour.tools.page')}</Button>
    </div>
  );
}

export function ToolsStep({ agents, tools, onChecked }: ToolsStepProps) {
  const [isChecking, setIsChecking] = useState(false);
  const rows = rowsOf(agents, tools);
  const missing = rows.find((row) => !row.available);
  const check = (): void => {
    setIsChecking(true);
    void postJson('/tools/check').then(onChecked).catch((err: Error) => toast.error(err.message)).finally(() => setIsChecking(false));
  };
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label={t('tour.tools.title')} className="flex flex-col gap-1 text-[13px]">
        {rows.map((row) => (
          <li key={row.id} className="flex justify-between gap-3"><span className="font-mono">{row.name}</span><span className="text-muted-foreground">{statusOf(row)}</span></li>
        ))}
      </ul>
      {(['tour.tools.agents', 'tour.tools.git', 'tour.tools.prs'] as const).map((key) => <p key={key} className="text-muted-foreground text-xs">{t(key)}</p>)}
      {missing && <Guidance row={missing} />}
      <Button type="button" size="xs" variant="outline" className="self-start" disabled={isChecking} onClick={check}>{t(isChecking ? 'tour.tools.checking' : 'tour.tools.check')}</Button>
    </div>
  );
}
