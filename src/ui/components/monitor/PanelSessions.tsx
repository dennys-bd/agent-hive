import { SquareTerminalIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { inFlow } from '../../../tasks';
import type { Worker } from '../../../types';
import { PanelCommands } from '@/components/monitor/PanelCommands';
import { useBranches } from '@/components/QuickDialogs';
import { SessionName } from '@/components/SessionLabel';
import type { CommandRuns } from '@/hooks/use-command-runs';
import { t } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { type PanelChip, panelTime } from '@/lib/monitor-panel';

interface PanelSessionsProps { activity: Activity; chips: readonly PanelChip[]; shown?: PanelChip; workers: Worker[]; commandRuns: CommandRuns; onPick(chip: PanelChip): void }
interface ChipProps { chip: PanelChip; isShown: boolean; isOnly: boolean; onPick(chip: PanelChip): void }

// In a narrow panel a session's id is cut before the meta gives anything up
const CHIP = 'flex max-w-full shrink-0 cursor-pointer items-center gap-[5px] overflow-hidden rounded-[4px] px-1.5 py-0.5 @max-[340px]:[&_.font-mono]:max-w-[62px]';

// The fill tells the shown chip from the others, so an only one has none
function colourOf(isShown: boolean, isOnly: boolean): string {
  if (!isShown) return 'hover:text-foreground';
  return isOnly ? 'text-foreground [&_.font-mono]:text-muted-foreground' : 'bg-accent text-foreground [&_.font-mono]:text-soft';
}

// Not scrollIntoView: it would scroll the monitor's grid as well, to whichever panel's chip changed last
function bringIntoRow(chip: HTMLElement): void {
  const row = chip.parentElement;
  if (row === null) return;
  const { left, right } = chip.getBoundingClientRect();
  const edges = row.getBoundingClientRect();
  if (left < edges.left) row.scrollLeft += left - edges.left;
  else if (right > edges.right) row.scrollLeft += right - edges.right;
}

function Chip({ chip, isShown, isOnly, onPick }: ChipProps) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isShown && button.current !== null) bringIntoRow(button.current);
  }, [isShown]);
  return (
    <button ref={button} type="button" aria-pressed={isShown} onClick={() => onPick(chip)} className={`${CHIP} ${colourOf(isShown, isOnly)}`}>
      {chip.who === undefined
        ? <><SquareTerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />{chip.label}</>
        : <SessionName who={chip.who} />}
    </button>
  );
}

// `stage · time`, no stage outside the flow; a local activity's checkout and its branch, once read
function useMeta(activity: Activity, workers: Worker[]): string {
  const { workspace } = activity.activity;
  const branch = useBranches(activity.kind === 'local', workspace)[workspace];
  const parts = activity.kind === 'local'
    ? [t('monitor.panel.checkout'), branch]
    : [inFlow(activity.task) ? activity.task.stage : undefined, panelTime(activity, workers, Date.now())];
  return parts.filter((part) => part !== undefined && part !== null).join(' · ');
}

// Beside a command chip the meta gives way first, and in a narrow panel it goes (#973)
const META_GIVES_WAY = '[&:has([data-command-chip])>[data-meta]]:shrink-[99] @max-[340px]:[&:has([data-command-chip])>[data-meta]]:hidden';
// A long command and a long meta would leave the sessions no width at all: about one chip stays in sight, and the rest scrolls
const SESSIONS_STAY = '@min-[340px]:[&:has([data-command-chip])>fieldset]:min-w-[64px]';

/** A panel's sessions row (#964): one chip per session and terminal of the activity, scrolled sideways when they do not fit, then its commands
 * (#973) and the meta. */
export function PanelSessions({ activity, chips, shown, workers, commandRuns, onPick }: PanelSessionsProps) {
  const meta = useMeta(activity, workers);
  return (
    <div className={`flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap border-b pr-2.5 pb-1.5 pl-1.5 text-muted-foreground text-xs ${META_GIVES_WAY} ${SESSIONS_STAY}`}>
      {chips.length > 0 && (
        <fieldset aria-label={t('monitor.panel.sessions')} className="scrollbar-none flex min-w-0 flex-1 gap-0.5 overflow-x-auto">
          {chips.map((chip) => <Chip key={chip.key} chip={chip} isShown={chip.key === shown?.key} isOnly={chips.length === 1} onPick={onPick} />)}
        </fieldset>
      )}
      <PanelCommands activity={activity} commandRuns={commandRuns} />
      <span data-meta="" title={meta} className="ml-auto min-w-0 max-w-[60%] truncate">{meta}</span>
    </div>
  );
}
