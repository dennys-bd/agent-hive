import { type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import type { FieldValue, ItemField } from '../../types';
import { FieldCell } from '@/components/FieldCell';
import { Spinner } from '@/components/ui/spinner';
import { useFieldWrite } from '@/hooks/use-field-write';
import type { FieldAnswer } from '@/hooks/use-item-fields';
import { t } from '@/i18n';
// biome-ignore lint/suspicious/noShadowRestrictedNames: valueOf is the module's interface (#1253)
import { type DateTimeParts, type Incomplete, partsOf, valueOf } from '@/lib/field-datetime';

export interface DateTimeEditorProps { itemId: string; field: ItemField; display: ReactNode; onWritten(answer: FieldAnswer): void }

const INPUT = 'h-6 rounded-[5px] border border-input bg-card px-1.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[invalid=true]:border-destructive';
const ROW_BUTTON = 'text-muted-foreground text-xs hover:text-foreground';
const isSame = (a: DateTimeParts, b: DateTimeParts): boolean => a.date === b.date && a.time === b.time;

interface Refs { cell: RefObject<HTMLButtonElement | null>; date: RefObject<HTMLInputElement | null>; time: RefObject<HTMLInputElement | null> }

// The open editor's draft and its rules: what saving writes, what is missing, where the focus goes after
function useDraft(field: ItemField, write: (value: FieldValue) => Promise<boolean>, isBusy: boolean) {
  const [parts, setParts] = useState<DateTimeParts>();
  const [missing, setMissing] = useState<Incomplete>();
  const [isHalfTyped, setIsHalfTyped] = useState(false);
  const refs: Refs = { cell: useRef<HTMLButtonElement>(null), date: useRef<HTMLInputElement>(null), time: useRef<HTMLInputElement>(null) };
  const shouldFocusCell = useRef(false);
  const initial = partsOf(field.value);
  useEffect(() => {
    if (parts === undefined && shouldFocusCell.current) refs.cell.current?.focus();
    shouldFocusCell.current = false;
  });
  const close = (isFocusReturned: boolean): void => {
    shouldFocusCell.current = isFocusReturned; // never taken from where the user went
    setParts(undefined);
    setMissing(undefined);
    setIsHalfTyped(false);
  };
  const send = async (value: FieldValue, isFocusReturned: boolean): Promise<void> => {
    await write(value);
    close(isFocusReturned);
  };
  const save = (isEnter: boolean): void => {
    if (parts === undefined || isBusy) return;
    if (isSame(parts, initial) && !isHalfTyped) { // unchanged: no write, and leaving an untouched editor just closes it
      close(isEnter);
      return;
    }
    const answer = valueOf(parts, { isTimeOptional: field.isTimeOptional === true, isRequired: field.isRequired === true, isHalfTyped });
    if ('value' in answer) return void send(answer.value, isEnter);
    setMissing(answer.missing);
    if (isEnter) (answer.missing === 'needsDate' ? refs.date : refs.time).current?.focus();
  };
  return { parts, setParts, missing, isHalfTyped, setIsHalfTyped, refs, open: () => setParts(initial), close, send, save };
}

/** A datetime edited in its cell (#1253, handoff "Date and time"): a native date and time input, Enter or leaving both saves, Escape cancels;
 * clear writes null, and no time drops the time where the field allows it. What is incomplete writes nothing and says why. */
export function DateTimeEditor({ itemId, field, display, onWritten }: DateTimeEditorProps) {
  const { isBusy, write } = useFieldWrite(itemId, field, onWritten);
  const { parts, setParts, missing, isHalfTyped, setIsHalfTyped, refs, open, close, send, save } = useDraft(field, write, isBusy);
  const errorId = useId();
  if (parts === undefined) return <FieldCell ref={refs.cell} aria-label={t('field.edit', { field: field.name })} disabled={isBusy} onClick={open}>{display}</FieldCell>;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    if (e.key === 'Enter') save(true);
    else close(true);
  };
  // Moving between the inputs or to the row is not leaving
  const onBlur = (e: FocusEvent<HTMLDivElement>): void => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) save(false); };
  const invalid = (which: Incomplete) => (missing === which ? { 'aria-invalid': true, 'aria-describedby': errorId } as const : {});
  const dropTime = (): void => { setParts({ ...parts, time: '' }); setIsHalfTyped(false); refs.date.current?.focus(); };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the key and blur events only bubble up from the two inputs inside; the wrapper has no role of its own
    <div className="flex w-full min-w-0 flex-col gap-1" onKeyDown={onKeyDown} onBlur={onBlur}>
      <div className="flex min-w-0 gap-1">
        <input
          // biome-ignore lint/a11y/noAutofocus: the editor opens on a click, and the date is where the user goes next
          ref={refs.date} autoFocus type="date" aria-label={t('field.datetime.date', { field: field.name })} value={parts.date} disabled={isBusy}
          className={`${INPUT} min-w-0 flex-1`} {...invalid('needsDate')} onChange={(e) => setParts({ ...parts, date: e.target.value })}
        />
        <input
          ref={refs.time} type="time" aria-label={t('field.datetime.time', { field: field.name })} value={parts.time} disabled={isBusy}
          className={`${INPUT} w-[74px]`} {...invalid('needsTime')} onChange={(e) => { setParts({ ...parts, time: e.target.value }); setIsHalfTyped(e.target.validity.badInput); }}
        />
      </div>
      {isBusy ? <span className="flex items-center gap-1 text-muted-foreground text-xs"><Spinner />{t('settings.saving')}</span> : (
        <div className="flex items-center gap-3">
          {missing !== undefined && <span id={errorId} role="alert" className="text-destructive text-xs">{t(missing === 'needsDate' ? 'field.datetime.needsDate' : 'field.datetime.needsTime')}</span>}
          {field.value !== null && !field.isRequired && <button type="button" className={ROW_BUTTON} onClick={() => void send(null, true)}>{t('field.clear')}</button>}
          {field.isTimeOptional && (parts.time !== '' || isHalfTyped) && <button type="button" className={ROW_BUTTON} onClick={dropTime}>{t('field.datetime.noTime')}</button>}
        </div>
      )}
    </div>
  );
}
