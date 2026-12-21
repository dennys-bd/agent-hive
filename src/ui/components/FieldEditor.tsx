import { CheckIcon } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { toast } from '@/lib/toast';
import { STATUS } from '../../field-values';
import type { FieldValue, ItemField } from '../../types';
import { DateTimeEditor } from '@/components/DateTimeEditor';
import { FieldCell } from '@/components/FieldCell';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { LongTextEditor } from '@/components/LongTextEditor';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useFieldWrite } from '@/hooks/use-field-write';
import { type FieldAnswer, readFields } from '@/hooks/use-item-fields';
import { t } from '@/i18n';
import { shownOf } from '@/lib/field-datetime';

const MUTED = 'text-muted-foreground';
const MULTI_KINDS: ReadonlySet<ItemField['type']> = new Set(['assignees', 'labels', 'multiSelect', 'users']);

// #1253: a ClickUp checkbox, a choice of the stored words true and false, shown as yes and no
const isCheckbox = (field: ItemField): boolean => field.options?.length === 2 && field.options.includes('true') && field.options.includes('false');
const wordOf = (field: ItemField, option: string): string => {
  if (!isCheckbox(field)) return option;
  return option === 'true' ? t('field.checkbox.true') : t('field.checkbox.false');
};

export interface FieldEditorProps {
  itemId: string; // namespaced: the source is its prefix
  field: ItemField;
  display?: ReactNode; // how the value looks: a table cell's own rendering; plain text when absent
  context?: ReactNode; // #1253: the long text dialog's line, the task's id and title
  onWritten(answer: FieldAnswer): void; // the write's re-read fields and row
}
type EditorProps = FieldEditorProps & { display: ReactNode };

// The sidebar's value: the text, the logins joined, or — when empty
function FieldText({ value }: { value: FieldValue }) {
  const text = value === null ? '' : Array.isArray(value) ? value.join(', ') : String(value);
  return text === '' ? <span className={MUTED}>—</span> : <span className="truncate">{text}</span>;
}

// A choice's options: the field's own, else read when its menu opens (a table cell knows no milestones, issue types or assignable users)
function useOptions(itemId: string, field: ItemField): { options?: string[]; load(): void } {
  const [read, setRead] = useState<string[]>();
  const load = (): void => {
    if (field.options !== undefined || read !== undefined) return;
    readFields(itemId).then(
      (fields) => setRead(fields?.find((f) => f.name === field.name)?.options ?? []),
      (err: unknown) => toast.error(err instanceof Error ? err.message : String(err)),
    );
  };
  return { options: field.options ?? read, load };
}

// A single-select, an iteration, a milestone or an issue type (ProjectStatusSelect's pattern): the options with the current one checked, limpar when set
function ChoiceEditor({ itemId, field, display, onWritten }: EditorProps) {
  const { isBusy, write } = useFieldWrite(itemId, field, onWritten);
  const { options, load } = useOptions(itemId, field);
  return (
    <DropdownMenu onOpenChange={(isOpen) => { if (isOpen) load(); }}>
      <DropdownMenuTrigger asChild disabled={isBusy}>
        <FieldCell aria-label={t('field.edit', { field: field.name })}>{display}</FieldCell>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[320px] w-[220px] overflow-y-auto">
        {options === undefined && <p className={`px-2 py-1.5 text-xs ${MUTED}`}>{t('project.loading')}</p>}
        {options?.map((option) => (
          <DropdownMenuItem key={option} onSelect={() => { if (option !== field.value) void write(option); }}>
            <CheckIcon aria-hidden="true" className={`size-3.5 ${option === field.value ? '' : 'invisible'}`} />
            <span className="truncate">{wordOf(field, option)}</span>
          </DropdownMenuItem>
        ))}
        {field.value !== null && field.name !== STATUS && !field.isRequired && ( // a required field (#826) is never cleared; a task is always in a column: Status is changed, never cleared
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void write(null)}>{t('field.clear')}</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The assignees and the labels (IssueLabelsPopover's pattern): a checkbox per value, the current ones first; a toggle writes the whole new set
function MultiEditor({ itemId, field, display, onWritten }: EditorProps) {
  const { isBusy, write } = useFieldWrite(itemId, field, onWritten);
  const { options, load } = useOptions(itemId, field);
  const current = Array.isArray(field.value) ? field.value : [];
  const toggle = (value: string): void => void write(current.includes(value) ? current.filter((v) => v !== value) : [...current, value]);
  return (
    <Popover onOpenChange={(isOpen) => { if (isOpen) load(); }}>
      <PopoverTrigger asChild>
        <FieldCell aria-label={t('field.edit', { field: field.name })}>{display}</FieldCell>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex max-h-[320px] w-[220px] flex-col gap-1 overflow-y-auto p-2">
        {options === undefined
          ? <p className={`text-xs ${MUTED}`}>{t('project.loading')}</p>
          : [...new Set([...current, ...options])].map((value) => (
            <label key={value} className="flex items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-muted">
              <input type="checkbox" checked={current.includes(value)} disabled={isBusy} onChange={() => toggle(value)} />
              {value}
            </label>
          ))}
      </PopoverContent>
    </Popover>
  );
}

// An input's text as the field's value: empty clears, a number field's text is a number
const parsed = (type: ItemField['type'], draft: string): FieldValue => {
  const text = draft.trim();
  if (text === '') return null;
  return type === 'number' ? Number(text) : text;
};

// A text, a number or a date (Editable's pattern): the value until a click, then an input saved on Enter or blur, cancelled on Escape
function InputEditor({ itemId, field, display, onWritten }: EditorProps) {
  const [draft, setDraft] = useState<string>();
  const isClosed = useRef(true); // Enter's save unmounts the input: its blur must not save again
  const { isBusy, write } = useFieldWrite(itemId, field, onWritten);
  const close = (): void => {
    isClosed.current = true;
    setDraft(undefined);
  };
  const save = (): void => {
    if (isClosed.current || draft === undefined) return;
    const value = parsed(field.type, draft);
    close();
    if (value !== field.value) void write(value);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  if (draft === undefined) {
    const open = (): void => {
      isClosed.current = false;
      setDraft(field.value === null ? '' : String(field.value));
    };
    return <FieldCell aria-label={t('field.edit', { field: field.name })} disabled={isBusy} onClick={open}>{display}</FieldCell>;
  }
  return (
    <Input
      autoFocus aria-label={field.name} type={field.type === 'text' ? 'text' : field.type} value={draft} className="h-6 px-1.5 text-xs"
      onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={onKeyDown}
    />
  );
}

/** One field's editor (#686), by kind: a choice menu, the assignees' or the labels' checkboxes, a text, number or date input, a long text's
 * dialog or a date and time (#1253). A read-only kind is its value as text. Each write goes to the source at once; its answer (the re-read
 * fields and row) is the caller's to show. */
export function FieldEditor(props: FieldEditorProps) {
  const { field } = props;
  const text = field.type === 'datetime' ? shownOf(field.value) : typeof field.value === 'string' ? wordOf(field, field.value) : field.value;
  const editor: EditorProps = { ...props, display: props.display ?? <FieldText value={text} /> };
  if (field.type === 'longText') return <LongTextEditor itemId={props.itemId} field={field} context={props.context} onWritten={props.onWritten} />;
  if (field.readOnly) return <span className="min-w-0 truncate" title={t('field.readOnly')}>{editor.display}</span>;
  if (field.type === 'datetime') return <DateTimeEditor {...editor} />;
  if (MULTI_KINDS.has(field.type)) return <MultiEditor {...editor} />;
  if (field.type === 'text' || field.type === 'number' || field.type === 'date') return <InputEditor {...editor} />;
  return <ChoiceEditor {...editor} />;
}
