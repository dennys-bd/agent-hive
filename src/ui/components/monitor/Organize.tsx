// The parts of the monitor's organizar mode (#967): its bar in the header, what a panel's head shows, the cell that pins, and the key that drops it.
import { GripVerticalIcon, PlusIcon } from 'lucide-react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect } from 'react';
import { OWNS_ESCAPE } from '@/components/DetailPanel';
import { acceptsMonitorKey } from '@/components/monitor/panel-actions';
import { SIZES } from '@/components/monitor/PanelMenu';
import { PinPicker } from '@/components/monitor/PinPicker';
import type { PanelOrganize } from '@/components/monitor/use-organize-grid';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import type { Activity } from '@/lib/activities';
import type { PanelCell } from '@/lib/monitor-grid';
import { restoredLayout } from '@/lib/monitor-organize';
import { cancelOrganizing, finishOrganizing, type MonitorColumns, type PanelSize, updateMonitorView, withLayout, withSize } from '@/lib/monitor-view';

/** fitting: the columns that fit, absent before the grid's first measure. columns: the ones drawn. listed: the activities' keys in the sidebar's
 * order, which restaurar gives back. */
export interface OrganizeBarProps { fitting?: number; columns: number; listed: readonly string[] }

const COLUMNS: readonly MonitorColumns[] = [2, 3, 4];

/** refusal: why it cannot be picked now. */
interface Option<T> { value: T; text: string; refusal?: string }
interface ChoiceProps<T> { label: string; options: readonly Option<T>[]; picked: T | undefined; onPick(value: T): void; className?: string }

// aria-disabled and not disabled, whose button shows no tooltip and takes no focus, so nobody could learn why
function Choice<T>({ label, options, picked, onPick, className = '' }: ChoiceProps<T>) {
  return (
    <fieldset aria-label={label} className={`flex shrink-0 gap-0.5 rounded-md bg-accent p-0.5 font-medium text-[11px] ${className}`}>
      {options.map(({ value, text, refusal }) => (
        <button
          key={text} type="button" aria-pressed={value === picked} aria-disabled={refusal !== undefined} title={refusal}
          onClick={() => { if (refusal === undefined) onPick(value); }}
          className={`whitespace-nowrap rounded-[4px] px-[5px] py-0.5 aria-disabled:cursor-default aria-disabled:opacity-45 ${value === picked ? 'bg-background text-foreground' : 'text-soft hover:text-foreground'}`}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}

/** The header's bar in the mode. The header drags the window (#583): the controls opt out to keep their clicks. */
export function OrganizeBar({ fitting, columns, listed }: OrganizeBarProps) {
  const options = COLUMNS.map((value) => ({
    value: value as number, text: String(value), ...(fitting !== undefined && value > fitting ? { refusal: t('monitor.organize.tooNarrow') } : {}),
  }));
  // Written even when it is the count already drawn: a narrow window may draw fewer than the stored ones, and the click chooses it
  const pick = (value: number): void => {
    const chosen = COLUMNS.find((one) => one === value);
    if (chosen !== undefined) updateMonitorView((view) => withLayout(view, view.pins, chosen));
  };
  return (
    <>
      <span title={t('monitor.organize.hint')} className="min-w-0 flex-1 truncate text-muted-foreground">{t('monitor.organize.hint')}</span>
      <span aria-hidden="true" className="shrink-0 text-muted-foreground">{t('monitor.organize.columns')}</span>
      <Choice label={t('monitor.organize.columns')} options={options} picked={columns} onPick={pick} className="[&_button]:[-webkit-app-region:no-drag]" />
      <Button
        type="button" size="xs" variant="outline" title={t('monitor.organize.restoreHint')} className="shrink-0 [-webkit-app-region:no-drag]"
        onClick={() => updateMonitorView((view) => restoredLayout(view, listed))}
      >
        {t('monitor.organize.restore')}
      </Button>
      <Button type="button" size="xs" className="shrink-0 [-webkit-app-region:no-drag]" onClick={finishOrganizing}>{t('monitor.organize.done')}</Button>
    </>
  );
}

const STEPS: Readonly<Partial<Record<string, -1 | 1>>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/** The grip at the start of a panel's head. position: from 1. */
export function OrganizeHandle({ name, position, organize }: { name: string; position: number; organize: PanelOrganize }) {
  const { total, move, drag } = organize;
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const step = STEPS[event.key];
    if (step === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault(); // the grid would scroll
    move(step);
  };
  return (
    <button
      type="button" data-organize-focus="" title={t('monitor.organize.moveHint')} aria-label={t('monitor.organize.move', { name, n: position, total })} onKeyDown={onKeyDown} {...drag}
      className="-ml-1 flex size-[22px] shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground hover:text-foreground active:cursor-grabbing"
    >
      <GripVerticalIcon aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** A panel's size, columns × rows. */
export function SizePicker({ activity, size }: { activity: string; size: PanelSize }) {
  const options = SIZES.map((value) => ({ value, text: value.replace('x', '×') }));
  return <Choice label={t('monitor.organize.size')} options={options} picked={size} onPick={(next) => updateMonitorView((view) => withSize(view, activity, next))} />;
}

/** fixar atividade, the grid's last cell. */
export function PinCell({ activities, cell, onPicked }: { activities: readonly Activity[]; cell: PanelCell; onPicked(key: string): void }) {
  return (
    <div
      style={{ gridColumn: `${cell.column + 1} / span 1`, gridRow: `${cell.row + 1} / span 1` }}
      className="flex min-h-0 min-w-0 scroll-m-3 items-start justify-center rounded-lg border border-empty border-dashed pt-4"
    >
      <PinPicker activities={activities} onPicked={onPicked}>
        <Button type="button" size="sm" variant="outline" data-organize-focus=""><PlusIcon aria-hidden="true" />{t('monitor.pinActivity')}</Button>
      </PinPicker>
    </div>
  );
}

// Not a repeat: the press it comes from closed the picker or ended a drag, and is still held
const isPlainEscape = (event: KeyboardEvent): boolean =>
  event.key === 'Escape' && !event.repeat && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;

/** Escape drops the draft, unless something else closes on that key. It acts last, on window's bubble phase, and judges the page as the key found it,
 * at the capture phase: Settings closes on the way without preventing the event. */
export function useOrganizeEscape(isOn: boolean): void {
  useEffect(() => {
    if (!isOn) return undefined;
    let isOurs = false;
    const judge = (event: KeyboardEvent): void => {
      const isOwned = event.target instanceof Element && event.target.closest(OWNS_ESCAPE) !== null;
      isOurs = isPlainEscape(event) && acceptsMonitorKey(event) && !isOwned;
    };
    const leave = (event: KeyboardEvent): void => { if (isOurs && !event.defaultPrevented) cancelOrganizing(); };
    window.addEventListener('keydown', judge, true);
    window.addEventListener('keydown', leave);
    return () => {
      window.removeEventListener('keydown', judge, true);
      window.removeEventListener('keydown', leave);
    };
  }, [isOn]);
}
