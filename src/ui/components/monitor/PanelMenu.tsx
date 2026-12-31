import { CheckIcon, MoreHorizontalIcon } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';
import { KeyHint } from '@/components/KeyHint';
import { CommandPicker } from '@/components/monitor/CommandPicker';
import type { PanelActions } from '@/components/monitor/panel-actions';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { focusPanel, useMonitorFocus } from '@/lib/monitor-focus';
import { type PanelSize, updateMonitorView, withoutPin, withSize } from '@/lib/monitor-view';

/** size: its pin's. */
interface PanelMenuProps { activity: Activity; name: string; isPinned: boolean; isExpanded: boolean; size: PanelSize; actions: PanelActions }

const SIZES: readonly PanelSize[] = ['1x1', '2x1', '1x2', '2x2'];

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

/** A panel's ⋯ (#966). Size and unpin belong to a pin, so a panel that has none does not offer them. */
export function PanelMenu({ activity, name, isPinned, isExpanded, size, actions }: PanelMenuProps) {
  const key = activityKey(activity);
  const trigger = useRef<HTMLButtonElement>(null);
  const { focused, isPicking } = useMonitorFocus();
  // Where the keyboard goes once the menu has closed: its focus trap would pull back a terminal that took it at the pick. 'away': the item sends it
  // somewhere itself, now or when the session is back. Nothing picked: Radix returns it to the ⋯
  const picked = useRef<'panel' | 'away'>(undefined);
  const pick = (act: (() => void) | undefined, to: 'panel' | 'away' = 'panel') => (): void => {
    picked.current = to;
    act?.();
  };
  const onCloseAutoFocus = (event: Event): void => {
    const to = picked.current;
    picked.current = undefined;
    if (to === undefined) return;
    event.preventDefault();
    if (to === 'panel') focusPanel(key);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            ref={trigger} type="button" title={t('monitor.panel.menu')} aria-label={t('monitor.panel.menuName', { name })}
            className="flex size-[22px] shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
          >
            <MoreHorizontalIcon aria-hidden="true" className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[260px]" onCloseAutoFocus={onCloseAutoFocus} onKeyDownCapture={holdModifiedEnter}>
          <DropdownMenuItem onSelect={pick(actions.open, 'away')}>{t('monitor.panel.open')}<KeyHint id="monitorOpen" /></DropdownMenuItem>
          <DropdownMenuItem onSelect={pick(actions.toggleExpand)}>
            {t(isExpanded ? 'monitor.panel.backToGrid' : 'monitor.panel.expand')}<KeyHint id="monitorExpand" />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {isPinned && (
            <>
              <SizeMenu size={size} onPick={(next) => pick(() => updateMonitorView((view) => withSize(view, key, next)))()} />
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={pick(() => updateMonitorView((view) => withoutPin(view, key)))}>{t('monitor.unpin')}</DropdownMenuItem>
            </>
          )}
          {actions.wake === undefined
            ? <DropdownMenuItem disabled={actions.sleep === undefined} onSelect={pick(actions.sleep)}>{t('session.sleep')}<KeyHint id="monitorSleep" /></DropdownMenuItem>
            : <DropdownMenuItem onSelect={pick(actions.wake, 'away')}>{t('session.continue')}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {isPicking && focused === key && <CommandPicker activity={activity} anchor={trigger} />}
    </>
  );
}
