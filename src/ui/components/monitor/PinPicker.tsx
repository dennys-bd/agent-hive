import { type ReactElement, useRef, useState } from 'react';
import { barTitle } from '@/components/ActivityBar';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { panelStatus } from '@/lib/monitor-panel';
import { rowStatus } from '@/lib/monitor-sidebar';
import { updateMonitorView, useMonitorView, withPin } from '@/lib/monitor-view';
import { STATUS_TEXT } from '@/lib/status';

interface PinPickerProps { activities: readonly Activity[]; children: ReactElement; onPicked(key: string): void }

// cmdk's own filter would also match a row's value, the activity's key, and reorder the rows by its score
function matchesText(_value: string, search: string, keywords: string[] = []): number {
  const text = search.trim().toLowerCase();
  return keywords.some((word) => word.toLowerCase().includes(text)) ? 1 : 0;
}

function PickerRow({ activity, onPick }: { activity: Activity; onPick(key: string): void }) {
  const key = activityKey(activity);
  const name = barTitle(activity);
  const { workspace } = activity.activity;
  return (
    <CommandItem value={key} keywords={[name, workspace]} onSelect={() => onPick(key)} className="text-xs">
      <WorkspaceSquare name={workspace} />
      <span title={name} className="min-w-0 flex-1 truncate">{name}</span>
      <span className={`shrink-0 ${STATUS_TEXT[panelStatus(activity)]}`}>{rowStatus(activity).text}</span>
    </CommandItem>
  );
}

/** fixar atividade (#965): the activities not pinned, behind the trigger given as `children`. onPicked: the key just pinned, for whoever draws its
 * panel to give it the keyboard. */
export function PinPicker({ activities, children, onPicked }: PinPickerProps) {
  const { pins } = useMonitorView();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const isPick = useRef(false); // the popover closes on a pick, whose panel takes the keyboard, not the trigger
  const free = activities.filter((activity) => !pins.some((pin) => pin.activity === activityKey(activity)));
  const change = (next: boolean): void => {
    if (next) {
      isPick.current = false;
      setSearch('');
    }
    setIsOpen(next);
  };
  const pick = (key: string): void => {
    isPick.current = true;
    updateMonitorView((view) => withPin(view, key));
    setIsOpen(false);
    onPicked(key);
  };
  return (
    <Popover open={isOpen} onOpenChange={change}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent aria-label={t('monitor.pinActivity')} className="w-[300px] p-0" onCloseAutoFocus={(event) => { if (isPick.current) event.preventDefault(); }}>
        <Command label={t('monitor.picker.search')} filter={matchesText} loop>
          <CommandInput value={search} onValueChange={setSearch} aria-label={t('monitor.picker.search')} placeholder={t('monitor.picker.search')} />
          <CommandList>
            <CommandEmpty>{free.length === 0 ? t('monitor.picker.none') : t('search.none', { term: search.trim() })}</CommandEmpty>
            <CommandGroup>{free.map((activity) => <PickerRow key={activityKey(activity)} activity={activity} onPick={pick} />)}</CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
