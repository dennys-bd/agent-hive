import { CircleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { DistroRows } from '@/components/settings/DistroInstallRow';
import { machineName, usersOf } from '@/components/settings/machine-copy';
import { blocksOf, type MachineBlock, type SavedWorkspace } from '@/components/settings/machine-rows';
import { ROWS, WindowsLackRow } from '@/components/settings/MachineRow';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import type { MachinesRead } from '@/lib/machines';
import { toast } from '@/lib/toast';
import { terminalFontStack } from '@/lib/xterm-setup';
import { LOCAL_MACHINE } from '../../../types.js';

interface MachinesCardProps { read: MachinesRead; workspaces: readonly SavedWorkspace[]; terminalFont: string }

function BlockHeader({ block }: { block: MachineBlock }) {
  return (
    <div className="flex min-h-8 items-center gap-2">
      <span className="font-semibold text-sm">{machineName(block.id)}</span>
      {block.id !== LOCAL_MACHINE && <Badge variant="secondary">WSL</Badge>}
      <span className="text-muted-foreground text-xs">{usersOf(block)}</span>
    </div>
  );
}

function Versions({ versions }: Pick<MachineBlock, 'versions'>) {
  if (versions.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 font-mono text-xs">
      {versions.map(({ name, version }) => (
        <li key={name} data-version="">{name}{version !== undefined && <>{' '}<span className="text-muted-foreground">{version}</span></>}</li>
      ))}
    </ul>
  );
}

function BlockLine({ line }: { line: NonNullable<MachineBlock['line']> }) {
  const text = t(line.key, line.vars);
  if (line.isNote) return <p className="text-muted-foreground text-xs">{text}</p>;
  return <p className="flex items-start gap-1.5 text-xs"><CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" /><span>{text}</span></p>;
}

function WindowsRows({ block, read }: { block: MachineBlock; read: MachinesRead }) {
  if (block.lacks.length === 0) return null;
  return (
    <ul className={ROWS}>
      {block.lacks.map((lack) => <WindowsLackRow key={lack.what} lack={lack} block={block} hasWinget={read.host.winget === true} jobs={read.jobs} onInstall={read.install} onCancel={read.cancel} />)}
    </ul>
  );
}

/** Settings › execution's first card (#1340): what each machine a workspace uses has, and a row for each thing it lacks. On a Windows with WSL
 *  only: any other system has one machine, and its page says nothing of machines. */
export function MachinesCard({ read, workspaces, terminalFont }: MachinesCardProps) {
  const [isChecking, setChecking] = useState(false);
  const { machines, host, recheck, reload } = read;
  if (machines === undefined || host.wsl !== true) return null;
  const { blocks, unused } = blocksOf({ machines, host }, workspaces);
  const checkAgain = (): void => {
    setChecking(true);
    recheck().catch(() => toast.error(t('settings.workspaces.machineCheckFailed'))).finally(() => setChecking(false));
  };
  const action = <Button type="button" variant="ghost" size="sm" disabled={isChecking} onClick={checkAgain}>{t('settings.install.do.recheck')}</Button>;
  return (
    <SettingsGroup title="settings.machines" hint="settings.machines.hint" action={action} flush>
      {blocks.map((block) => (
        <fieldset key={block.id} aria-label={machineName(block.id)} className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t px-5 py-4 first:border-t-0">
          <BlockHeader block={block} />
          <Versions versions={block.versions} />
          {block.hiveNode !== undefined && <p className="text-muted-foreground text-xs">{t('settings.machines.hiveNode', { version: block.hiveNode })}</p>}
          {block.line && <BlockLine line={block.line} />}
          {block.id === LOCAL_MACHINE
            ? <WindowsRows block={block} read={read} />
            : <DistroRows block={block} isChecking={isChecking} fontFamily={terminalFontStack(terminalFont)} reload={reload} />}
        </fieldset>
      ))}
      {unused.length > 0 && (
        <div className="flex flex-col gap-1 border-t px-5 py-3 text-muted-foreground text-xs">
          {unused.map((distro) => <p key={distro}>{t('settings.machines.unused', { distro })}</p>)}
        </div>
      )}
    </SettingsGroup>
  );
}
