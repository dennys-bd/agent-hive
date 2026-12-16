import { XIcon } from 'lucide-react';
import { type KeyboardEvent, useRef, useState } from 'react';
import { REFUSAL } from '@/components/settings/FlowRow';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { t } from '@/i18n';
import { type EntryKind, isNameOpen, splitEntries } from '@/lib/settings-wait';

/** A typed list's value: its entries, and the text it refused, still typed ('' = none). Both live in the stage's draft, so a refused entry stops a
 * save while another stage is open, and is there when the stage is opened again. */
export interface Entries { list: string[]; refused: string }

interface EntryListProps {
  id: string; label: string; hint: string; placeholder: string; kind: EntryKind; entries: Entries;
  empty?: string; // what an empty list says, once its last entry was removed or a save was refused
  isRefused?: boolean; // the last save was refused
  className?: string; onChange(entries: Entries): void;
}

/** A wait's typed list of chips (#1187): the checks under só estes, the repositories the reviews leave out. Enter, a comma or leaving the field
 * adds; what is refused stays typed, to be corrected. */
export function EntryList({ id, label, hint, placeholder, kind, entries, empty, isRefused = false, className = '', onChange }: EntryListProps) {
  const { list, refused } = entries;
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(refused);
  const [isEmptied, setEmptied] = useState(false);
  const isEmptyShown = empty !== undefined && list.length === 0 && typed.trim() === '' && (isEmptied || isRefused);
  const message = splitEntries(refused, list, kind).message ?? (isEmptyShown ? empty : undefined);
  const add = (): void => {
    const next = splitEntries(typed, list, kind);
    setTyped(next.refused);
    if (next.refused !== refused || next.list.length !== list.length) onChange({ list: next.list, refused: next.refused });
  };
  const type = (text: string): void => {
    setTyped(text);
    if (refused !== '') onChange({ list, refused: '' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' && (event.key !== ',' || isNameOpen(typed))) return;
    event.preventDefault();
    add();
  };
  const remove = (name: string): void => {
    onChange({ list: list.filter((entry) => entry !== name), refused });
    setEmptied(list.length === 1);
    field.current?.focus();
  };
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <Label htmlFor={id}>{label}</Label>
      <div className="flex min-h-9 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border border-input px-1.5 py-[3px] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 has-aria-invalid:border-destructive has-aria-invalid:focus-within:ring-destructive/35 dark:bg-input/30">
        {list.map((name) => (
          <span key={name} className="flex max-w-full items-center gap-0.5 rounded-sm border pl-2 font-mono text-xs leading-6">
            <span title={name} className="truncate">{name}</span>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={t('settings.stages.ci.checks.remove', { name })} onClick={() => remove(name)}><XIcon /></Button>
          </span>
        ))}
        <Input
          ref={field} id={id} value={typed} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-invalid={message !== undefined} aria-describedby={`${id}-message ${id}-hint`}
          onChange={(e) => type(e.target.value)} onKeyDown={onKeyDown} onBlur={add}
          className="h-7 w-auto min-w-32 flex-1 border-0 bg-transparent px-1 font-mono text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
        />
      </div>
      {message !== undefined && <p id={`${id}-message`} role="alert" className={REFUSAL}>{message}</p>}
      <p id={`${id}-hint`} className="text-muted-foreground text-xs">{hint}</p>
    </div>
  );
}
