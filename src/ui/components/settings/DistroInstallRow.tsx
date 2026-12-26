import { CopyIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { DistroInstallTerminal } from '@/components/settings/DistroInstallTerminal';
import { hintOf, machineName, toolName } from '@/components/settings/machine-copy';
import type { MachineBlock } from '@/components/settings/machine-rows';
import { MachineRow, PageLink, ROWS } from '@/components/settings/MachineRow';
import { Button } from '@/components/ui/button';
import { type DistroInstallRead, type OpenInstall, useDistroInstall } from '@/hooks/use-distro-install';
import { t } from '@/i18n';
import { toast } from '@/lib/toast';
import type { MachineLack } from '../../../types.js';

function copy(text: string): void {
  navigator.clipboard.writeText(text).then(() => toast.success(t('detail.copied')), (err: Error) => toast.error(err.message));
}

function Command({ id, command, distro, isDisabled, onRun }: { id: string; command: string; distro: string; isDisabled: boolean; onRun(): void }) {
  return (
    <div id={id} className="flex items-center gap-2">
      <code className="min-w-0 flex-1 rounded-sm bg-muted px-2.5 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">{command}</code>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={t('settings.machines.copy')} onClick={() => copy(command)}><CopyIcon /></Button>
      <Button type="button" variant="outline" size="sm" disabled={isDisabled} onClick={onRun}>{t('settings.machines.run', { distro })}</Button>
    </div>
  );
}

// lack: absent on the row that only holds the terminal of a tool the distro does not lack
interface InstallRowProps { what: MachineLack['what']; lack?: MachineLack; block: MachineBlock; read: DistroInstallRead; shown?: OpenInstall; fontFamily: string }

// What a distro lacks (#1340): the command node 5's route answers, and in its place the terminal that runs it. No command, only the page
function DistroInstallRow({ what, lack, block, read, shown, fontFamily }: InstallRowProps) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const own = shown?.tool === what ? shown : undefined;
  const command = read.installs?.find((install) => install.tool === what)?.command;
  const run = (): void => void read.run(what);
  const action = (() => {
    if (own !== undefined) return own.isExited ? <Button type="button" variant="outline" size="sm" disabled={read.isOpening} onClick={run}>{t('settings.machines.runAgain')}</Button> : undefined;
    if (lack === undefined || read.installs === undefined) return undefined;
    if (command === undefined) return <PageLink url={lack.url} label={t('settings.machines.page')} />;
    return <Button type="button" variant="outline" size="sm" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} onClick={() => setOpen(!isOpen)}>{t('settings.machines.how')}</Button>;
  })();
  const body = (() => {
    if (own !== undefined) return <DistroInstallTerminal key={own.ptyId} ptyId={own.ptyId} machine={block.id} fontFamily={fontFamily} onExit={read.exit} onClose={read.hide} />;
    if (!isOpen || command === undefined) return undefined;
    const isDisabled = read.isOpening || shown?.isExited === false; // the server opens one terminal per distro
    return <Command id={id} command={command} distro={machineName(block.id)} isDisabled={isDisabled} onRun={run} />;
  })();
  return (
    <MachineRow isBlocking={lack?.level === 'blocking'} name={toolName(what, block.id)} hint={lack && hintOf(lack, block)} action={action}>{body}</MachineRow>
  );
}

interface DistroRowsProps { block: MachineBlock; isChecking: boolean; fontFamily: string; reload(): Promise<void> }

/** A distro's rows (#1340). A live terminal keeps its row even when a new answer no longer has its lack; once it exits, the lack decides. */
export function DistroRows({ block, isChecking, fontFamily, reload }: DistroRowsProps) {
  const installs = block.lacks.filter((lack) => lack.kind === 'install');
  const read = useDistroInstall(block.id, { isNeeded: installs.length > 0, isChecking, reload });
  const { terminal } = read;
  const isLacking = installs.some((lack) => lack.what === terminal?.tool);
  const shown = terminal !== undefined && (isLacking || !terminal.isExited) ? terminal : undefined;
  // one list with one key per tool, so a row that loses its lack keeps its terminal mounted
  const rows: { what: MachineLack['what']; lack?: MachineLack }[] = [...block.lacks.map((lack) => ({ what: lack.what, lack })), ...(shown === undefined || isLacking ? [] : [{ what: shown.tool }])];
  if (rows.length === 0) return null;
  return (
    <ul className={ROWS}>
      {rows.map(({ what, lack }) => (lack?.kind === 'login'
        ? <MachineRow key={`${what}-login`} isBlocking={lack.level === 'blocking'} name={toolName(what, block.id)} hint={hintOf(lack, block)} />
        : <DistroInstallRow key={what} what={what} lack={lack} block={block} read={read} shown={shown} fontFamily={fontFamily} />))}
    </ul>
  );
}
