import { EllipsisIcon, MoonIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Experiment, ExperimentLeftover, ExperimentStatus } from '../../../types';
import type { Benchmark } from '@/components/benchmark/benchmark-dock';
import { ArchiveConfirm, CancelConfirm, DeleteConfirm, DuplicateConfirm } from '@/components/benchmark/confirms';
import { headerActions } from '@/components/benchmark/execution/RunControls';
import { roundOf } from '@/components/benchmark/sidebar-groups';
import { SleepDialog } from '@/components/benchmark/sleep/SleepDialog';
import { WakeDialog } from '@/components/benchmark/sleep/WakeDialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { type MessageKey, t } from '@/i18n';

export interface ExperimentHeaderProps { benchmark: Benchmark; experiment: Experiment }

// running and sleeping read the round; the sleeping chip carries the moon (#468 owns the sleeping header)
const CHIP: Record<ExperimentStatus, { key: MessageKey; className: string }> = {
  running: { key: 'benchmark.header.chip.running', className: 'text-working' },
  sleeping: { key: 'benchmark.header.chip.sleeping', className: 'text-muted-foreground border-empty' },
  draft: { key: 'benchmark.header.chip.draft', className: 'text-empty' },
  done: { key: 'benchmark.header.chip.done', className: 'text-muted-foreground border-empty' },
  cancelled: { key: 'benchmark.header.chip.cancelled', className: 'text-muted-foreground border-empty' }, // #1122: the round it stopped at
};
const COMMIT_CHARS = 7;
// The head sits in the window header, which drags the window (#583): its controls opt out to keep their clicks, its text drags (#535)
const NO_DRAG_CONTROLS = '[&_:is(button,input)]:[-webkit-app-region:no-drag]';

function creatorOf({ createdBy }: Experiment): string {
  if (createdBy.kind === 'user') return t('benchmark.header.byUser');
  return t('benchmark.header.byMcp', { agent: createdBy.model === undefined ? createdBy.agent : `${createdBy.agent} · ${createdBy.model}` });
}
// The base branch is not in the UI's state, so the baseline names the commit alone
const monoTail = (e: Experiment): string => ` · ${t('benchmark.header.baseline', { commit: e.seed.commit.slice(0, COMMIT_CHARS) })} · ${creatorOf(e)}`;
// #1150: the drag region blocks text selection, so the id alone opts out; one click selects it whole for ⌘C, the rest still drags (#535)
const ID_SELECTABLE = 'inline-block [-webkit-app-region:no-drag] select-all'; // inline-block: Chromium collects app regions from boxes only

function Chip({ experiment }: { experiment: Experiment }) {
  const look = CHIP[experiment.status];
  // #465: parar após a rodada shows on the chip while the round runs out
  const key = experiment.status === 'running' && experiment.stopAfterRound === true ? 'benchmark.header.chip.stopping' : look.key;
  return (
    <span className={`inline-flex items-center gap-1 rounded-lg border border-current px-1.5 text-[11px] whitespace-nowrap ${look.className}`}>
      {experiment.status === 'sleeping' && <MoonIcon aria-hidden="true" className="size-3" />}
      {t(key, roundOf(experiment))}
    </span>
  );
}

// Enter commits (through the blur), Esc cancels; the ref is there because the field unmounts on Esc and a blur may still fire
function NameField({ name, onDone }: { name: string; onDone(next?: string): void }) {
  const isCancelled = useRef(false);
  return (
    <Input
      autoFocus aria-label={t('benchmark.header.nameLabel')} defaultValue={name} className="h-6 min-w-0 flex-1 px-1.5 text-[13px]"
      onBlur={(event) => { if (!isCancelled.current) onDone(event.target.value); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          isCancelled.current = true;
          onDone(undefined);
        }
      }}
    />
  );
}

interface MoreMenuProps { benchmark: Benchmark; experiment: Experiment; left?: readonly ExperimentLeftover[]; onOpen(): void; onRename(): void; onArchive(): void; onCancel(): void; onDelete(): void }

// #1110: enabled once the read says some finished run holds an activity; pending while its cleanup waits for the answer
function CleanItem({ benchmark, experiment, left }: Pick<MoreMenuProps, 'benchmark' | 'experiment' | 'left'>) {
  const isCleaning = benchmark.cleaning.includes(experiment.id);
  const isEmpty = left !== undefined && left.length === 0;
  return (
    <DropdownMenuItem disabled={isCleaning || left === undefined || isEmpty} onSelect={() => void benchmark.clean(experiment.id)}>
      {t(isCleaning ? 'benchmark.header.cleaning' : 'benchmark.header.clean')}
      {isEmpty && !isCleaning && <span className="ml-auto text-muted-foreground text-xs">{t('benchmark.header.cleanNone')}</span>}
    </DropdownMenuItem>
  );
}

function MoreMenu({ benchmark, experiment, left, onOpen, onRename, onArchive, onCancel, onDelete }: MoreMenuProps) {
  const isArchived = experiment.archived === true;
  // #1122: only a live experiment has something to end; a done one may still be resumed, a cancelled one never runs again
  const isCancellable = experiment.status === 'running' || experiment.status === 'sleeping';
  const { exportReport } = benchmark.slots;
  const isRenamePending = useRef(false);
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) onOpen(); }}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={t('benchmark.header.more')} title={t('benchmark.header.more')}><EllipsisIcon aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // The field opens once the menu is gone: while it is open its focus trap pulls focus out of the field, and its hand-back to the trigger
        // would blur the field, which commits the rename at once
        onCloseAutoFocus={(event) => {
          if (!isRenamePending.current) return;
          isRenamePending.current = false;
          event.preventDefault();
          onRename();
        }}
      >
        <DropdownMenuItem onSelect={() => { isRenamePending.current = true; }}>{t('benchmark.header.rename')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => (isArchived ? void benchmark.setArchived(experiment.id, false) : onArchive())}>
          {t(isArchived ? 'benchmark.header.unarchive' : 'benchmark.header.archive')}
        </DropdownMenuItem>
        <CleanItem benchmark={benchmark} experiment={experiment} left={left} />
        {exportReport && <DropdownMenuItem onSelect={() => exportReport(experiment)}>{t('benchmark.header.export')}</DropdownMenuItem>}
        {isCancellable && <DropdownMenuItem className="text-destructive" onSelect={onCancel}>{t('benchmark.header.cancel')}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive" onSelect={onDelete}>{t('benchmark.header.delete')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type HeaderDialog = 'duplicate' | 'delete' | 'cancel' | 'sleep' | 'wake' | 'archive';

// #1110: the leftovers, read when the ⋯ menu opens and again when archive is picked. Archive asks first while a finished run still holds an
// activity; unarchive never asks
function useLeftovers(benchmark: Benchmark, experiment: Experiment, ask: () => void) {
  const [left, setLeft] = useState<readonly ExperimentLeftover[]>();
  const read = async (): Promise<readonly ExperimentLeftover[]> => {
    setLeft(undefined);
    const runs = await benchmark.leftovers(experiment.id);
    setLeft(runs);
    return runs;
  };
  const archive = async (): Promise<void> => {
    if ((await read()).length > 0) ask();
    else await benchmark.setArchived(experiment.id, true);
  };
  const cleanAndArchive = async (): Promise<void> => {
    if (await benchmark.clean(experiment.id)) await benchmark.setArchived(experiment.id, true);
  };
  return { left, read, archive, cleanAndArchive };
}

/** The experiment's head in the window header's centre (#461, benchmark.hv.html's header slot): the name (renamed inline) and its chip, the mono
 * line, dormir while running, duplicar, the state's run actions on every tab (#1101; acordar in their place while asleep, #468), the ⋯ menu, and the
 * confirmations and the sleep dialogs it opens. */
export function ExperimentHeader({ benchmark, experiment }: ExperimentHeaderProps) {
  const [isRenaming, setRenaming] = useState(false);
  const [dialog, setDialog] = useState<HeaderDialog>();
  const leftovers = useLeftovers(benchmark, experiment, () => setDialog('archive'));
  const finish = (next?: string): void => {
    setRenaming(false);
    const name = next?.trim();
    if (name && name !== experiment.name) void benchmark.rename(experiment.id, name);
  };
  const close = (open: boolean): void => { if (!open) setDialog(undefined); };
  const done = (): void => setDialog(undefined);
  // The screen's data-exp="dormindo": acordar is the only action, on every tab, in place of the run actions
  const action = experiment.status === 'sleeping'
    ? <Button type="button" size="sm" onClick={() => setDialog('wake')}>{t('benchmark.sleep.wake')}</Button>
    : headerActions(experiment);
  return (
    <div className={`flex h-full min-w-0 flex-1 items-center gap-2 px-3 ${NO_DRAG_CONTROLS}`}>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2 font-medium text-[13px]">
          {isRenaming ? <NameField name={experiment.name} onDone={finish} /> : <span className="truncate">{experiment.name}</span>}
          <Chip experiment={experiment} />
        </span>
        <span className="truncate font-mono text-[11px] text-muted-foreground"><span className={ID_SELECTABLE}>{experiment.id}</span>{monoTail(experiment)}</span>
      </div>
      {experiment.status === 'running' && (
        <Button type="button" size="sm" variant="outline" title={t('benchmark.header.sleepTitle')} onClick={() => setDialog('sleep')}>
          <MoonIcon aria-hidden="true" />{t('benchmark.header.sleep')}
        </Button>
      )}
      <Button type="button" size="sm" variant="outline" onClick={() => setDialog('duplicate')}>{t('benchmark.header.duplicate')}</Button>
      {action}
      <MoreMenu
        benchmark={benchmark} experiment={experiment} left={leftovers.left} onOpen={() => void leftovers.read()}
        onRename={() => setRenaming(true)} onArchive={() => void leftovers.archive()} onCancel={() => setDialog('cancel')} onDelete={() => setDialog('delete')}
      />
      <DuplicateConfirm experiment={experiment} open={dialog === 'duplicate'} onOpenChange={close} onConfirm={() => benchmark.duplicate(experiment.id)} />
      <DeleteConfirm experiment={experiment} open={dialog === 'delete'} onOpenChange={close} onConfirm={() => benchmark.remove(experiment.id)} />
      <CancelConfirm experiment={experiment} open={dialog === 'cancel'} onOpenChange={close} />
      <ArchiveConfirm
        experiment={experiment} runs={leftovers.left?.length ?? 0} open={dialog === 'archive'} onOpenChange={close}
        onClean={leftovers.cleanAndArchive} onArchive={() => benchmark.setArchived(experiment.id, true)}
      />
      {dialog === 'sleep' && <SleepDialog experiment={experiment} onClose={done} />}
      {dialog === 'wake' && <WakeDialog experiment={experiment} onClose={done} />}
    </div>
  );
}
