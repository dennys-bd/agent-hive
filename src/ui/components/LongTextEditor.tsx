import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { MAX_LONG_TEXT } from '../../field-values';
import type { ItemField } from '../../types';
import { DialogBase } from '@/components/DialogBase';
import { FieldCell } from '@/components/FieldCell';
import { Spinner } from '@/components/ui/spinner';
import { useFieldWrite } from '@/hooks/use-field-write';
import type { FieldAnswer } from '@/hooks/use-item-fields';
import { formatCount, t } from '@/i18n';

export interface LongTextEditorProps { itemId: string; field: ItemField; context?: ReactNode; onWritten(answer: FieldAnswer): void }

const COUNT_FROM = 0.9; // the count shows from 90% of the limit
const LINES = 'line-clamp-3 whitespace-pre-line break-words text-left';
const BLANK_LINES = /\n\s*\n/g;
interface Note { text: string; isWrong: boolean }

// The footer note, the first that applies (handoff): required and empty, empty over a stored value, over the limit, near it, the hint
function noteOf(draft: string, field: ItemField, stored: string): Note {
  const isEmpty = draft.trim() === '';
  if (field.isRequired && isEmpty) return { text: t('field.required'), isWrong: true };
  if (isEmpty && stored !== '') return { text: t('field.longText.clears'), isWrong: false };
  const counts = { n: formatCount(draft.length), max: formatCount(MAX_LONG_TEXT) };
  if (draft.length > MAX_LONG_TEXT) return { text: t('field.longText.tooLong', counts), isWrong: true };
  if (draft.length >= MAX_LONG_TEXT * COUNT_FROM) return { text: t('field.longText.count', counts), isWrong: false };
  return { text: t('field.longText.hint'), isWrong: false };
}

// A read-only long text: the three lines, and show all when they cut it (ApprovalActions' Evidence pattern)
function ShownText({ text }: { text: string }) {
  const id = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isCut, setIsCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || isOpen) return;
    const read = (): void => setIsCut(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, [isOpen]);
  if (text === '') return <span className="text-muted-foreground">—</span>;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <p ref={ref} id={id} className={`m-0 text-xs ${isOpen ? 'whitespace-pre-line break-words' : LINES}`}>{text}</p>
      {(isCut || isOpen) && (
        <button type="button" aria-expanded={isOpen} aria-controls={id} onClick={() => setIsOpen(!isOpen)} className="self-start p-0 font-medium text-xs">
          {t(isOpen ? 'approval.evidenceLess' : 'approval.evidenceMore')}
        </button>
      )}
    </div>
  );
}

// The caret at the start, once per opening: a ref callback runs again on each render, and the textarea is a new element on each opening
function focusAtStart(el: HTMLTextAreaElement | null): void {
  if (el === null || el.dataset.focused === 'true') return;
  el.dataset.focused = 'true';
  el.focus();
  el.setSelectionRange(0, 0);
}

/** A long text (#1253, handoff "Long text"): three lines of plain text in the cell, edited in a dialog whose footer says what saving does.
 * An unchanged text closes with no write; an empty one writes null. A refusal keeps the dialog and the draft; the toast says why. */
export function LongTextEditor({ itemId, field, context, onWritten }: LongTextEditorProps) {
  const { isBusy, write } = useFieldWrite(itemId, field, onWritten);
  const [draft, setDraft] = useState<string>();
  const noteId = useId();
  const stored = typeof field.value === 'string' ? field.value : '';
  if (field.readOnly) {
    // keyed by the text, so a value read again measures its lines afresh
    const text = stored.replace(BLANK_LINES, '\n');
    return <ShownText key={text} text={text} />;
  }
  const note = draft === undefined ? undefined : noteOf(draft, field, stored);
  const save = async (): Promise<void> => {
    if (draft === undefined || draft === stored) return;
    // a rejection holds DialogBase open with the draft: writeField's toast already says why
    if (!(await write(draft.trim() === '' ? null : draft))) throw new Error('refused');
  };
  return (
    <>
      <FieldCell isMultiLine aria-label={t('field.edit', { field: field.name })} onClick={() => setDraft(stored)}>
        {stored === '' ? <span className="text-muted-foreground">—</span> : <span className={LINES}>{stored.replace(BLANK_LINES, '\n')}</span>}
      </FieldCell>
      <DialogBase
        open={draft !== undefined} onOpenChange={(isOpen) => { if (!isOpen && !isBusy) setDraft(undefined); }}
        title={field.name} context={context} size="md" primaryKey="mod" initialFocus="none" isFocusKept isCancelLocked={isBusy} cancelLabel={t('issue.cancel')}
        primary={{ label: isBusy ? <><Spinner /> {t('settings.saving')}</> : t('issue.save'), disabled: note?.isWrong === true, onConfirm: save }}
        footerNote={note && <span id={noteId} aria-live="polite" className={note.isWrong ? 'text-destructive' : undefined}>{note.text}</span>}
      >
        <textarea
          ref={focusAtStart} aria-label={field.name} aria-invalid={note?.isWrong === true} aria-describedby={noteId} value={draft ?? ''} readOnly={isBusy}
          onChange={(e) => setDraft(e.target.value)} className="h-[360px] w-full resize-none rounded-md border border-input bg-card p-2 text-[13px] leading-5 outline-none focus-visible:border-ring"
        />
      </DialogBase>
    </>
  );
}
