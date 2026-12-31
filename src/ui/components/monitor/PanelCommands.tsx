import { CheckIcon, SquareTerminalIcon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CommandRun } from '../../../command-runs';
import { act } from '@/components/actions';
import { KeyHint } from '@/components/KeyHint';
import { whereOf } from '@/components/monitor/run-in';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import type { CommandRuns } from '@/hooks/use-command-runs';
import { useOpenConsole } from '@/hooks/use-console';
import { useTick } from '@/hooks/use-tick';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { commandChips, runName, stopwatch } from '@/lib/monitor-commands';
import { focusPanel, isDomFocusOnNothing, openPicker } from '@/lib/monitor-focus';

/** What a chip does with its run. isStopping: from the press until the run is gone or the stop was refused. */
interface RunActions { see(run: CommandRun): void; stop(run: CommandRun): void; isStopping(run: CommandRun): boolean }

// The spinner keeps its size: the name is what gives way
const CHIP = 'flex h-5 min-w-0 items-center gap-[5px] overflow-hidden rounded-[4px] border px-1.5 font-mono text-[11px] [&>svg]:shrink-0';
// Two chips in a narrow panel need more than the row's usual share for their times and exit code
const TWO_CHIPS_NARROW = '@max-[420px]:has-[>:nth-child(2)]:max-w-[80%]';
const TEXT = 'flex min-w-0 cursor-pointer hover:text-foreground';
const FAILED = 'border-destructive bg-destructive/12 text-[color-mix(in_oklab,var(--destructive)_75%,var(--foreground))]';

const timeOf = (run: CommandRun, now: number): string => stopwatch((run.endedAt === undefined ? now : Date.parse(run.endedAt)) - Date.parse(run.startedAt));

// The name alone gives way, so the time or the exit code after it stays in sight. The tail brings its own " · "
function RunText({ run, tail, see }: { run: CommandRun; tail: string; see: RunActions['see'] }) {
  const name = runName(run);
  return (
    <button type="button" title={name} onClick={() => see(run)} className={TEXT}>
      <span className="min-w-0 truncate">{name}</span><span className="shrink-0 whitespace-pre">{tail}</span>
    </button>
  );
}

function RunningChip({ run, now, panel, actions }: { run: CommandRun; now: number; panel: string; actions: RunActions }) {
  const cancel = (): void => {
    actions.stop(run);
    focusPanel(panel); // the button goes away with the run, and the keyboard would fall on nothing
  };
  return (
    <span className={CHIP}>
      <Spinner />
      <RunText run={run} tail={` · ${timeOf(run, now)}`} see={actions.see} />
      <button
        type="button" title={t('monitor.run.cancel')} aria-label={t('monitor.run.cancelName', { name: runName(run) })} aria-disabled={actions.isStopping(run) || undefined} onClick={cancel}
        className="-mr-[3px] flex shrink-0 rounded-[3px] p-0.5 hover:bg-accent hover:text-foreground aria-disabled:opacity-50"
      >
        <XIcon aria-hidden="true" className="size-3" />
      </button>
    </span>
  );
}

function ResultChip({ run, now, see }: { run: CommandRun; now: number; see: RunActions['see'] }) {
  const isFailed = run.state === 'failed';
  const tail = isFailed ? t('monitor.run.failed', { name: '', code: run.exitCode ?? '' }) : ` · ${timeOf(run, now)}`;
  return (
    <span className={`${CHIP} ${isFailed ? FAILED : ''}`}>
      {!isFailed && <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-working" />}
      <RunText run={run} tail={tail} see={see} />
    </span>
  );
}

function RunRow({ run, now, actions }: { run: CommandRun; now: number; actions: RunActions }) {
  const name = runName(run);
  return (
    <li className="flex items-center gap-2 py-1 pr-1 pl-2">
      <span title={name} className="min-w-0 flex-1 truncate font-mono text-xs">{name}</span>
      <span className="shrink-0 text-muted-foreground text-xs">{timeOf(run, now)}</span>
      <Button type="button" size="icon-xs" variant="ghost" title={t('monitor.run.seeConsole')} aria-label={t('monitor.run.seeConsole')} onClick={() => actions.see(run)}><SquareTerminalIcon aria-hidden="true" /></Button>
      <Button
        type="button" size="xs" variant="outline" aria-label={t('monitor.run.cancelName', { name })} aria-disabled={actions.isStopping(run) || undefined} onClick={() => actions.stop(run)}
        className="aria-disabled:opacity-50"
      >
        {t('monitor.run.cancel')}
      </Button>
    </li>
  );
}

// Two or more. Drawn only then, so its popover goes when one is left
function ManyChip({ activity, runs, now, actions }: { activity: Activity; runs: readonly CommandRun[]; now: number; actions: RunActions }) {
  const key = activityKey(activity);
  const [isOpen, setIsOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const isAnother = useRef(false);
  // A run that ends takes its row, and the keyboard on its cancelar, away: the popover takes it, so Tab goes on from there
  // biome-ignore lint/correctness/useExhaustiveDependencies: the count is not read, it is when a row may have left
  useEffect(() => {
    if (isDomFocusOnNothing()) content.current?.focus();
  }, [runs.length]);
  // The picker opens after the popover is gone, which would take the keyboard back. With no trigger left to return to, the panel takes it, unless
  // the user has it elsewhere
  const onCloseAutoFocus = (event: Event): void => {
    if (isAnother.current) {
      isAnother.current = false;
      event.preventDefault();
      openPicker(key);
    } else if (trigger.current === null && isDomFocusOnNothing()) focusPanel(key);
  };
  const see = (run: CommandRun): void => {
    setIsOpen(false);
    actions.see(run);
  };
  const another = (): void => {
    isAnother.current = true;
    setIsOpen(false);
  };
  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <span className={CHIP}>
        <Spinner />
        <PopoverTrigger asChild>
          <button ref={trigger} type="button" className="min-w-0 cursor-pointer truncate hover:text-foreground">{t('monitor.run.many', { n: runs.length, time: timeOf(runs[0], now) })}</button>
        </PopoverTrigger>
      </span>
      <PopoverContent ref={content} align="end" aria-label={whereOf(activity)} onCloseAutoFocus={onCloseAutoFocus} className="w-[280px] p-1 text-[13px]">
        <div className="truncate px-2 py-1 text-muted-foreground text-xs">{whereOf(activity)}</div>
        <ul>{runs.map((run) => <RunRow key={run.ptyId} run={run} now={now} actions={{ ...actions, see }} />)}</ul>
        <div className="-mx-1 my-1 h-px bg-border" />
        <button type="button" onClick={another} className="flex w-full items-center rounded-sm px-2 py-1.5 hover:bg-accent">{t('monitor.run.another')}<KeyHint id="runCommand" /></button>
      </PopoverContent>
    </Popover>
  );
}

// Held for the row and not by each button: the same run may go from the popover to a chip of its own while it stops
function useRunActions(): RunActions {
  const openConsole = useOpenConsole();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const stop = ({ ptyId }: CommandRun): void => {
    if (stopping.has(ptyId)) return;
    setStopping((last) => new Set([...last, ptyId]));
    void act<unknown>(`/ptys/${encodeURIComponent(ptyId)}/stop`).then((answer) => {
      if (answer === undefined) setStopping((last) => new Set([...last].filter((id) => id !== ptyId)));
    });
  };
  return { see: (run) => openConsole?.(run.channelId, run.ptyId, true), stop, isStopping: (run) => stopping.has(run.ptyId) };
}

/** A panel's commands (#973): what runs, with its time, then how the last one to end did while that is news. It alone ticks, and only while a time
 * moves or a done chip waits to leave, so the panel's terminal is not drawn again each second. */
export function PanelCommands({ activity, commandRuns }: { activity: Activity; commandRuns: CommandRuns }) {
  const actions = useRunActions();
  const now = Date.now();
  const { running, result } = commandChips(commandRuns.runs, activity.activity.id, commandRuns.seen, now);
  useTick(running.length > 0 || result?.state === 'done');
  if (running.length === 0 && result === undefined) return null;
  return (
    <span data-command-chip="" className={`flex min-w-0 max-w-[65%] items-center gap-1 ${TWO_CHIPS_NARROW}`}>
      {running.length === 1 && <RunningChip run={running[0]} now={now} panel={activityKey(activity)} actions={actions} />}
      {running.length > 1 && <ManyChip activity={activity} runs={running} now={now} actions={actions} />}
      {result !== undefined && <ResultChip run={result} now={now} see={actions.see} />}
    </span>
  );
}
