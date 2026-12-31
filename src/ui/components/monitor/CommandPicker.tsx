import { SearchIcon } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import type { RecentLine } from '../../../command-runs';
import type { RunRequest } from '../../../run-request';
import { runInActivity } from '@/components/actions';
import { canRunIn, whereOf } from '@/components/monitor/run-in';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { useOpenConsole } from '@/hooks/use-console';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { getJson } from '@/lib/api';
import { swallowRepeats } from '@/lib/dock-layout';
import { relativeTime } from '@/lib/home';
import { askOf } from '@/lib/monitor-commands';
import { closePicker, focusPanel } from '@/lib/monitor-focus';
import { toast } from '@/lib/toast';
import { useWorkspaceCommands } from '@/lib/workspace-commands';

/** anchor: the panel's ⋯. */
interface CommandPickerProps { activity: Activity; anchor: RefObject<HTMLElement | null> }
/** lastRunAt: a recent line's, ISO; a command has none. */
interface Row { label: string; ask: RunRequest; lastRunAt?: string }

const LABEL = 'px-2 py-1 text-muted-foreground text-xs';

function isRecent(value: unknown): value is RecentLine {
  if (typeof value !== 'object' || value === null) return false;
  const { line, lastRunAt } = value as Record<string, unknown>;
  return typeof line === 'string' && typeof lastRunAt === 'string';
}

// Read at each opening. A failed read leaves the group out: the commands and the field are what the picker is for
function useRecents(workspace: string): readonly RecentLine[] {
  const [recents, setRecents] = useState<readonly RecentLine[]>([]);
  useEffect(() => {
    let isCurrent = true;
    getJson<unknown>(`/command-lines?workspace=${encodeURIComponent(workspace)}`).then(
      (value) => { if (isCurrent) setRecents(Array.isArray(value) ? value.filter(isRecent) : []); },
      () => undefined,
    );
    return () => { isCurrent = false; };
  }, [workspace]);
  return recents;
}

// The key held at that moment would go on into the terminal that takes the keyboard
function leave(key: string): void {
  swallowRepeats();
  closePicker();
  focusPanel(key);
}

// One start at a time. The picker leaves once the server took it, and moves no focus when it was closed meanwhile
function useRun(activity: Activity): (ask: RunRequest) => void {
  const openConsole = useOpenConsole();
  const isSending = useRef(false);
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => { isOpen.current = false; };
  }, []);
  return (ask) => {
    if (isSending.current) return;
    isSending.current = true;
    const { id, workspace } = activity.activity;
    void runInActivity(id, workspace, ask, openConsole).then((isTaken) => {
      isSending.current = false;
      if (isTaken && isOpen.current) leave(activityKey(activity));
    });
  };
}

function Option({ row, id, isActive, onPick }: { row: Row; id: string; isActive: boolean; onPick(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isActive) button.current?.scrollIntoView({ block: 'nearest' });
  }, [isActive]);
  return (
    // The pointer only tints: ↵ runs what the arrows highlighted, never what the pointer rests on. The press leaves the keyboard in the field
    <button
      ref={button} type="button" role="option" tabIndex={-1} id={id} aria-selected={isActive} onMouseDown={(event) => event.preventDefault()} onClick={onPick}
      className={`flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left ${isActive ? 'bg-accent' : 'hover:bg-accent/50'}`}
    >
      <span title={row.label} className={`min-w-0 flex-1 truncate ${row.lastRunAt === undefined ? '' : 'font-mono text-xs'}`}>{row.label}</span>
      {row.lastRunAt !== undefined && <span className="shrink-0 text-muted-foreground text-xs">{relativeTime(row.lastRunAt)}</span>}
    </button>
  );
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is no child of a listbox; the group only names its rows
    <div role="group" aria-label={heading}>
      <div aria-hidden="true" className={LABEL}>{heading}</div>
      {children}
    </div>
  );
}

// From none, ↓ starts at the first row and ↑ at the last; past an end it goes around
function moved(active: number | undefined, step: 1 | -1, count: number): number | undefined {
  if (count === 0) return undefined;
  if (active === undefined) return step === 1 ? 0 : count - 1;
  return (active + step + count) % count;
}

// Its own list, not cmdk's, which highlights its first row at each opening and each letter: ↵ would run it in place of the text
function PickerBody({ activity }: { activity: Activity }) {
  const { workspace } = activity.activity;
  const commands = useWorkspaceCommands(workspace);
  const recents = useRecents(workspace);
  const run = useRun(activity);
  const listId = useId();
  const [text, setText] = useState('');
  const [active, setActive] = useState<number>();
  const search = text.trim().toLowerCase();
  const matches = (row: Row): boolean => row.label.toLowerCase().includes(search);
  const named = commands.map((command): Row => ({ label: command, ask: { command } })).filter(matches);
  const typed = recents.map(({ line, lastRunAt }): Row => ({ label: line, ask: { line }, lastRunAt })).filter(matches);
  const rows = [...named, ...typed];
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(moved(active, event.key === 'ArrowDown' ? 1 : -1, rows.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const ask = (active === undefined ? undefined : rows[active]?.ask) ?? askOf(text, commands);
      if (ask !== undefined) run(ask);
    }
  };
  const options = (some: readonly Row[], from: number) => some.map((row, i) => (
    <Option key={row.label} row={row} id={`${listId}-${from + i}`} isActive={active === from + i} onPick={() => run(row.ask)} />
  ));
  return (
    <>
      <div className={LABEL}>{t('monitor.run.title', { where: whereOf(activity) })}</div>
      <div className="m-1 flex items-center gap-1.5 rounded-md border bg-background px-2 py-[5px] text-muted-foreground focus-within:border-ring">
        <SearchIcon aria-hidden="true" className="size-3 shrink-0" />
        <input
          type="text" role="combobox" aria-label={t('monitor.run.field')} aria-autocomplete="list" aria-expanded={rows.length > 0} aria-controls={listId}
          aria-activedescendant={active === undefined ? undefined : `${listId}-${active}`} placeholder={t('monitor.run.placeholder')} autoComplete="off" spellCheck={false}
          value={text} onChange={(event) => { setText(event.target.value); setActive(undefined); }} onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent font-mono text-foreground text-xs outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div role="listbox" id={listId} aria-label={t('monitor.run.field')} className="max-h-[300px] overflow-y-auto">
        {named.length > 0 && <Group heading={t('monitor.run.commands')}>{options(named, 0)}</Group>}
        {typed.length > 0 && <Group heading={t('monitor.run.recents')}>{options(typed, named.length)}</Group>}
      </div>
      <div className="flex justify-between px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground"><span>{t('monitor.run.enterHint')}</span><span>{t('monitor.run.escHint')}</span></div>
    </>
  );
}

/** The command picker of a monitor's panel (#973): a command of the workspace, a recent line or a new one, run in the panel's activity. Mounted
 * only while it is open, so each opening starts blank. An activity that cannot run one says why and closes it. */
export function CommandPicker({ activity, anchor }: CommandPickerProps) {
  const isRunnable = canRunIn(activity);
  useEffect(() => {
    if (isRunnable) return;
    toast(t('monitor.run.noWorktree'));
    closePicker();
  }, [isRunnable]);
  if (!isRunnable) return null;
  return (
    <Popover open onOpenChange={(isOpen) => { if (!isOpen) closePicker(); }}>
      <PopoverAnchor virtualRef={anchor} />
      {/* Radix would hand the keyboard back to what had it before: leave() or the user's click already chose */}
      <PopoverContent
        align="end" aria-label={t('monitor.run.title', { where: whereOf(activity) })} className="w-[400px] p-1 text-[13px]"
        onEscapeKeyDown={() => leave(activityKey(activity))} onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <PickerBody activity={activity} />
      </PopoverContent>
    </Popover>
  );
}
