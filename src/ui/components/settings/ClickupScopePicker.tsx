// The ClickUp scope picker (#1249): a combobox whose popover searches one listbox of the team's Spaces, Folders and Lists. Opening reads the
// Spaces, expanding a Space reads its tree, and the first keystroke reads every tree not read yet, so the search covers the whole team.
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { type KeyboardEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useClickupScopes } from '@/hooks/use-clickup-scopes';
import { type MessageKey, t } from '@/i18n';
import { matchRows, type TreeRow, treeRows } from '@/lib/clickup-tree-rows';
import { scopeKeyOf, scopePath, treeKey } from '@/lib/settings-clickup';
import { type ClickupScope, scopeOf } from '../../../sources/clickup-scope';
import type { ClickupScopeEntry, ClickupScopePath } from '../../../types';

export const KIND_LABEL: Record<ClickupScope['kind'], MessageKey> = {
  space: 'settings.source.clickup.kind.space', folder: 'settings.source.clickup.kind.folder', list: 'settings.source.clickup.kind.list',
};
const INDENT_PX = 16; // one nesting level, the design's tree step
const BASE_PX = 8;

interface ClickupScopePickerProps {
  id: string; team: string; value: ClickupScopePath;
  taken: Readonly<Record<string, string>>; // scopeKeyOf → the other source reading it
  isInvalid: boolean; describedBy?: string; disabled?: boolean;
  onPick(entry: ClickupScopeEntry): void;
}

interface ScopeRowsProps { rows: readonly TreeRow[]; chosen: string; expanded?: ReadonlySet<string>; taken: Readonly<Record<string, string>>; onToggle(space: string): void; onChoose(entry: ClickupScopeEntry): void }

// expanded is undefined while searching: matches show flat, with no chevron
function ScopeRows({ rows, chosen, expanded, taken, onToggle, onChoose }: ScopeRowsProps) {
  return (
    <>
      {rows.map((row) => {
        const isOpen = expanded?.has(row.entry.path.space) ?? false;
        const owner = taken[row.key];
        return (
          <CommandItem key={row.key} value={row.key} onSelect={() => onChoose(row.entry)} style={{ paddingLeft: `${BASE_PX + (row.level - 1) * INDENT_PX}px` }}>
            {row.kind === 'space' && expanded !== undefined
              // the chevron toggles without picking; keyboard users toggle with → and ← in the search
              ? <button type="button" tabIndex={-1} aria-label={t('settings.source.clickup.expand', { name: row.entry.name })} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); onToggle(row.entry.path.space); }}><ChevronRightIcon className={isOpen ? 'rotate-90' : undefined} /></button>
              : <span className="size-4 shrink-0" />}
            <CheckIcon className={row.key === chosen ? 'opacity-100' : 'opacity-0'} />
            <span className="truncate">{row.entry.name}</span>
            <span className="ml-auto shrink-0 text-muted-foreground text-xs">{t(KIND_LABEL[row.kind])}{owner === undefined ? '' : t('settings.source.clickup.taken', { name: owner })}</span>
          </CommandItem>
        );
      })}
    </>
  );
}

export function ClickupScopePicker({ id, team, value, taken, isInvalid, describedBy, disabled, onPick }: ClickupScopePickerProps) {
  const store = useClickupScopes();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [active, setActive] = useState('');
  const spaces = store.spaces[team] ?? [];
  const trees = Object.fromEntries(spaces.map((s) => [s.path.space, store.trees[treeKey(team, s.path.space)] ?? []]));
  const rows = search === '' ? treeRows(spaces, trees, expanded) : matchRows(treeRows(spaces, trees, new Set(Object.keys(trees))), search);
  const isChosen = value.space !== '';
  const label = isChosen ? scopePath(value, spaces, store.trees[treeKey(team, value.space)] ?? []) : t('settings.source.clickup.scopePlaceholder');
  const toggle = (space: string, on = !expanded.has(space)): void => {
    if (on) void store.loadTree(team, space);
    setExpanded(new Set(on ? [...expanded, space] : [...expanded].filter((s) => s !== space)));
  };
  const openPicker = (next: boolean): void => { setOpen(next); setSearch(''); if (next) void store.loadSpaces(team); };
  const type = (text: string): void => { setSearch(text); if (text !== '') void store.loadAll(team, spaces.map((s) => s.path.space)); };
  const choose = (entry: ClickupScopeEntry): void => { onPick(entry); void store.loadTree(team, entry.path.space); openPicker(false); };
  function onKey(e: KeyboardEvent): void {
    const space = spaces.find((s) => scopeKeyOf(s.path) === active);
    if (search !== '' || space === undefined || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    e.preventDefault();
    toggle(space.path.space, e.key === 'ArrowRight');
  }
  return (
    <Popover open={open} onOpenChange={openPicker}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} aria-invalid={isInvalid || undefined} aria-describedby={describedBy} disabled={disabled} className="w-full min-w-0 justify-between font-normal">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={isChosen ? 'truncate' : 'truncate text-muted-foreground'}>{label}</span>
            {isChosen && <span className="shrink-0 text-muted-foreground text-xs">{t(KIND_LABEL[scopeOf(value).kind])}</span>}
          </span>
          <ChevronDownIcon className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0">
        <Command shouldFilter={false} value={active} onValueChange={setActive} onKeyDown={onKey} label={t('settings.source.clickup.search')}>
          <CommandInput value={search} onValueChange={type} aria-label={t('settings.source.clickup.search')} placeholder={t('settings.source.clickup.searchPlaceholder')} />
          <CommandList>
            <ScopeRows rows={rows} chosen={isChosen ? scopeKeyOf(value) : ''} expanded={search === '' ? expanded : undefined} taken={taken} onToggle={toggle} onChoose={choose} />
          </CommandList>
          <p className="border-t px-3 py-2 text-muted-foreground text-xs">{t('settings.source.clickup.scopeHint')}</p>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
