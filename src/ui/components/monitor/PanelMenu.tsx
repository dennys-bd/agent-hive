import { CheckIcon, MoreHorizontalIcon } from 'lucide-react';
import { type ComponentProps, type KeyboardEvent, useRef } from 'react';
import type { RunRequest } from '../../../run-request';
import { runInActivity } from '@/components/actions';
import { KeyHint } from '@/components/KeyHint';
import { CommandPicker } from '@/components/monitor/CommandPicker';
import type { PanelActions } from '@/components/monitor/panel-actions';
import { canRunIn, whereOf } from '@/components/monitor/run-in';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useOpenConsole } from '@/hooks/use-console';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { focusPanel, openPicker, useMonitorFocus } from '@/lib/monitor-focus';
import { type PanelSize, updateMonitorView, withoutPin, withSize } from '@/lib/monitor-view';
import { useWorkspaceCommands } from '@/lib/workspace-commands';

/** size: its pin's. */
interface PanelMenuProps { activity: Activity; name: string; isPinned: boolean; isExpanded: boolean; size: PanelSize; actions: PanelActions }

type Destination = 'panel' | 'away' | 'picker';

export const SIZES: readonly PanelSize[] = ['1x1', '2x1', '1x2', '2x2'];

// Radix picks the focused item on Enter whatever is held with it, so the panel's keys would run one (#966: they do nothing in the menu)
const holdModifiedEnter = (event: KeyboardEvent): void => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)) event.stopPropagation();
};

function SizeMenu({ size, onPick }: { size: PanelSize; onPick(size: PanelSize): void }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t('monitor.panel.size')}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-[120px] min-w-0">
        <DropdownMenuRadioGroup value={size}>
          {SIZES.map((one) => (
            <DropdownMenuRadioItem key={one} value={one} onSelect={() => onPick(one)}>
              {one.replace('x', '×')}
              {one === size && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

// executar (#973): on every panel, pinned or not
function RunMenu({ activity, onRun, onOther }: { activity: Activity; onRun(ask: RunRequest): void; onOther(): void }) {
  const commands = useWorkspaceCommands(activity.activity.workspace);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={!canRunIn(activity)} className="data-[disabled]:pointer-events-none data-[disabled]:opacity-50">{t('monitor.run.menu')}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-[230px]">
        <DropdownMenuLabel className="truncate">{whereOf(activity)}</DropdownMenuLabel>
        {commands.map((command) => (
          <DropdownMenuItem key={command} onSelect={() => onRun({ command })}><span title={command} className="min-w-0 truncate">{command}</span></DropdownMenuItem>
        ))}
        {commands.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem onSelect={onOther}>{t('monitor.run.other')}<KeyHint id="runCommand" /></DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

// Radix hands its props and ref to the button through asChild
function MoreButton({ name, ...props }: ComponentProps<'button'> & { name: string }) {
  return (
    <button
      type="button" title={t('monitor.panel.menu')} aria-label={t('monitor.panel.menuName', { name })} {...props}
      className="flex size-[22px] shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
    >
      <MoreHorizontalIcon aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** A panel's ⋯ (#966). Size and unpin belong to a pin, so a panel that has none does not offer them. */
export function PanelMenu({ activity, name, isPinned, isExpanded, size, actions }: PanelMenuProps) {
  const key = activityKey(activity);
  const trigger = useRef<HTMLButtonElement>(null);
  const { focused, isPicking } = useMonitorFocus();
  const openConsole = useOpenConsole();
  // Where the keyboard goes once the menu has closed: its focus trap would pull back a terminal that took it at the pick, and dismiss a picker
  // opened there (#973). 'away': the item sends it somewhere itself, now or when the session is back. Nothing picked: Radix returns it to the ⋯
  const picked = useRef<Destination>(undefined);
  const pick = (act: (() => void) | undefined, to: Destination = 'panel') => (): void => {
    picked.current = to;
    act?.();
  };
  const onCloseAutoFocus = (event: Event): void => {
    const to = picked.current;
    picked.current = undefined;
    if (to === undefined) return;
    event.preventDefault();
    if (to === 'panel') focusPanel(key);
    else if (to === 'picker') openPicker(key);
  };
  const run = (ask: RunRequest): void => void runInActivity(activity.activity.id, activity.activity.workspace, ask, openConsole);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><MoreButton ref={trigger} name={name} /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[260px]" onCloseAutoFocus={onCloseAutoFocus} onKeyDownCapture={holdModifiedEnter}>
          <DropdownMenuItem onSelect={pick(actions.open, 'away')}>{t('monitor.panel.open')}<KeyHint id="monitorOpen" /></DropdownMenuItem>
          <DropdownMenuItem onSelect={pick(actions.toggleExpand)}>
            {t(isExpanded ? 'monitor.panel.backToGrid' : 'monitor.panel.expand')}<KeyHint id="monitorExpand" />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <RunMenu activity={activity} onRun={(ask) => pick(() => run(ask))()} onOther={pick(undefined, 'picker')} />
          {isPinned && <SizeMenu size={size} onPick={(next) => pick(() => updateMonitorView((view) => withSize(view, key, next)))()} />}
          <DropdownMenuSeparator />
          {isPinned && <DropdownMenuItem onSelect={pick(() => updateMonitorView((view) => withoutPin(view, key)))}>{t('monitor.unpin')}</DropdownMenuItem>}
          {actions.wake === undefined
            ? <DropdownMenuItem disabled={actions.sleep === undefined} onSelect={pick(actions.sleep)}>{t('session.sleep')}<KeyHint id="monitorSleep" /></DropdownMenuItem>
            : <DropdownMenuItem onSelect={pick(actions.wake, 'away')}>{t('session.continue')}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {isPicking && focused === key && <CommandPicker activity={activity} anchor={trigger} />}
    </>
  );
}
