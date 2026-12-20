import { PlusIcon } from 'lucide-react';
import { type KeyboardEvent, useRef, useState } from 'react';
import { ScopeBar, SearchField, SearchFooter } from '@/components/SearchChrome';
import { ROW, SearchRowItem } from '@/components/SearchRows';
import { type OpenFile, useOpenFile } from '@/components/terminal-tabs';
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { type SearchFilesState, useSearchFiles } from '@/hooks/use-search-files';
import { type MessageKey, t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { itemPage, type Operation, type OperationContext, operationsFor, viewOf } from '@/lib/operations';
import { taskRef } from '@/lib/operations-activity';
import { type GroupId, nextScope, parseQuery, operationRows, type Scope, type SearchFiles, type SearchGroup, type SearchRow, searchGroups } from '@/lib/search';
import { selectInTree } from '@/lib/tree-place';

// returnTo: what held the focus before the search opened, when a reopen (a key pressed while open) keeps the first one; default, what holds it now
// page: a › page the search opens on (#585), the run-command key's commands of a task
export interface SearchDialogProps { scope: Scope; ctx: OperationContext; activities: Activity[]; returnTo?: Element | null; page?: { title: string; operations: Operation[] }; onClose(): void }

const GROUP_KEY: Record<GroupId, MessageKey> = {
  recent: 'home.recent', pending: 'search.group.pending', activities: 'search.scope.activities', tasks: 'search.scope.tasks', commands: 'search.scope.commands',
  files: 'search.scope.files',
};

const itemIdOf = (row: SearchRow): string | undefined => {
  if (row.kind === 'activity') return row.activity.task.item.itemId;
  return row.kind === 'task' ? row.task.item.itemId : undefined;
};
// What a row is known by within its kind: an operation's id, a file's path (#133), else its item id
const rowKey = (row: SearchRow): string | undefined => {
  if (row.kind === 'operation') return row.view.operation.id;
  return row.kind === 'file' ? row.path : itemIdOf(row);
};
// cmdk's value: unique across the groups, since a recent activity may also need you
const rowValue = (group: GroupId, row: SearchRow): string => `${group}:${row.kind}:${rowKey(row)}`;

/** A › page (#584): its name beside the field, the context its operations run in, and the operations. */
interface Page { title: string; ctx: OperationContext; operations: Operation[] }

// ↵ (the handoff): an operation with › opens its page and the search stays; everything else closes it first, then acts. The search closes
// first, so a dialog the operation opens takes the focus; a file opens as a tree click opens it (#133)
function openRow(row: SearchRow, ctx: OperationContext, onClose: () => void, push: (page: Page) => void, openFile?: OpenFile): void {
  const children = row.kind === 'operation' ? row.view.operation.children : undefined;
  if (row.kind === 'operation' && children !== undefined) {
    push({ title: row.view.label, ctx, operations: children(ctx) });
    return;
  }
  onClose();
  if (row.kind === 'activity') ctx.nav.openActivity(row.activity.task.item.itemId);
  else if (row.kind === 'task') ctx.nav.startTask({ itemId: row.task.item.itemId });
  else if (row.kind === 'operation') row.view.operation.run?.(ctx);
  else if (ctx.activity !== undefined) openFile?.(activityKey(ctx.activity), row.path); // a file (#133): the editor pane, a Hive design the design pane
}

// ⌘↵: an activity's or a task's details in the flow; a file selected in the files sidebar (#133); nothing on an operation
function showRow(row: SearchRow, ctx: OperationContext, onClose: () => void): void {
  if (row.kind === 'file') {
    if (ctx.activity === undefined) return;
    onClose();
    selectInTree(ctx.activity.activity.id, row.path);
    return;
  }
  const itemId = itemIdOf(row);
  if (itemId === undefined) return;
  onClose();
  ctx.nav.showFlow(itemId);
}

// ⌘↵'s label in the footer: ver no fluxo on an activity or a task, revelar na árvore on a file (#133), none on an operation
function secondaryOf(row: SearchRow | undefined): string | undefined {
  if (row === undefined || row.kind === 'operation') return undefined;
  return t(row.kind === 'file' ? 'search.key.reveal' : 'detail.showFlow');
}

// The field, the scope and the page stack. A prefix typed first switches the scope and leaves the field (the handoff); a page has no scope
function useSearchState(initial: Scope, first?: Page) {
  const [scope, setScope] = useState(initial);
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState<Page[]>(first === undefined ? [] : [first]);
  const page = pages.at(-1);
  const type = (text: string): void => {
    if (page !== undefined) {
      setQuery(text);
      return;
    }
    const parsed = parseQuery(text, scope);
    setScope(parsed.scope);
    setQuery(parsed.query);
  };
  const push = (next: Page): void => { setPages([...pages, next]); setQuery(''); };
  const back = (): void => { setPages(pages.slice(0, -1)); setQuery(''); };
  return { scope, setScope, query, setQuery, type, page, push, back };
}
type SearchState = ReturnType<typeof useSearchState>;

// The open activity's paths and marks once they are read (#133); none while they load, after a failure, or with no activity open
const filesOf = (read: SearchFilesState | undefined): SearchFiles | undefined => (read?.status === 'ready' ? { paths: read.files.files, marks: read.files.marks } : undefined);

// What the list shows: a page's operations, or the search's groups for the scope and the query
function groupsOf(search: SearchState, ctx: OperationContext, activities: Activity[], files?: SearchFiles): SearchGroup[] {
  const { page, scope, query } = search;
  if (page !== undefined) {
    const rows = operationRows(page.operations.filter((op) => op.available(page.ctx)).map((op) => viewOf(op, page.ctx)), query);
    return rows.length === 0 ? [] : [{ id: 'commands', rows }];
  }
  const operations = operationsFor(ctx).map((op) => viewOf(op, ctx));
  return searchGroups({ scope, query, tasks: ctx.state.tasks, workers: ctx.state.workers, liveActivities: ctx.state.activities, activityRecords: ctx.state.activityRecords, activities, operations, files });
}

// → on an activity or a task row (the spec): a page with that item's operations, e.g. #466 → parar todas; nothing on an operation or a file
function itemPageOf(row: SearchRow, ctx: OperationContext): Page | undefined {
  if (row.kind === 'operation' || row.kind === 'file') return undefined; // a file has no operations page (#133)
  const task = row.kind === 'activity' ? row.activity.task : row.task;
  const page = itemPage(ctx, task, row.kind === 'activity' ? row.activity : undefined);
  return { title: `${taskRef(task)} →`, ...page };
}

// → and ← move the caret while it has somewhere to go; at the field's end → opens a page, at its start ← goes back
const caretAt = (target: EventTarget, isEnd: boolean): boolean =>
  target instanceof HTMLInputElement && target.selectionStart === (isEnd ? target.value.length : 0);

// root: the top-level context, which a → page is built from, not a page's own
interface KeyArgs { current?: SearchRow; search: SearchState; ctx: OperationContext; root: OperationContext; onClose(): void }

// Tab cycles the scopes (none on a page), ⌘↵ is the row's secondary, → opens a row's page, ← and Backspace on the empty field go back
function searchKeys({ current, search, ctx, root, onClose }: KeyArgs) {
  return (e: KeyboardEvent<HTMLDivElement>): void => {
    const { page, query } = search;
    if (e.key === 'Tab') {
      e.preventDefault();
      if (page === undefined) search.setScope(nextScope(search.scope, e.shiftKey ? -1 : 1));
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (current) showRow(current, ctx, onClose);
    } else if (e.key === 'ArrowRight' && current !== undefined && caretAt(e.target, true)) {
      const next = itemPageOf(current, root);
      if (next === undefined) return;
      e.preventDefault();
      search.push(next);
    } else if (e.key === 'ArrowLeft' && page !== undefined && caretAt(e.target, false)) {
      e.preventDefault();
      search.back();
    } else if (e.key === 'Backspace' && query === '' && page !== undefined) {
      e.preventDefault();
      search.back();
    }
  };
}

const NOTE = 'px-2.5 py-3 text-[13px] text-muted-foreground';

/** The no-result rows (#774, decision 3): + criar tarefa opens the create-task dialog with the term; + nova atividade the Start dialog,
 * which creates it on arrival and starts on it (#584). */
interface NoResultCreates { onCreateTask(): void; onNewActivity(): void }

function NoResult({ term, canCreate, onCreateTask, onNewActivity }: { term: string; canCreate: boolean } & NoResultCreates) {
  return (
    <>
      <p className={NOTE}>{t('search.none', { term })}</p>
      {canCreate && (
        <>
          <CommandItem value="create-task" onSelect={onCreateTask} className={ROW}><PlusIcon />{t('search.createTask', { term })}</CommandItem>
          <CommandItem value="new-activity" onSelect={onNewActivity} className={ROW}><PlusIcon />{t('search.newActivity', { term })}</CommandItem>
        </>
      )}
    </>
  );
}

// The arquivos scope's note (#133): no activity open, so no tree to search, or its tree could not be read; none on a page or another scope
function filesNote(search: SearchState, ctx: OperationContext, tree: SearchFilesState | undefined): MessageKey | undefined {
  if (search.scope !== 'files' || search.page !== undefined) return undefined;
  if (ctx.activity === undefined) return 'search.files.noActivity';
  return tree?.status === 'error' ? 'search.files.failed' : undefined;
}

// The nested repositories whose files are missing from the list (#1264), above it so a full list never pushes it out of view; arquivos only
function SkippedNote({ search, read }: { search: SearchState; read: SearchFilesState | undefined }) {
  if (search.scope !== 'files' || search.page !== undefined || read?.status !== 'ready' || read.files.skipped.length === 0) return null;
  return <p className="border-b px-3.5 py-2 text-muted-foreground text-xs">{t('search.files.skipped', { names: read.files.skipped.join(', ') })}</p>;
}

interface EmptyListProps extends NoResultCreates { note?: MessageKey; term: string; canCreate: boolean }

// What the list says with no row: the arquivos scope's note (#133), inline, no toast; else nothing found, with the two create rows in tarefas (#584, #774)
function EmptyList({ note, term, ...rows }: EmptyListProps) {
  if (note !== undefined) return <p className={NOTE}>{t(note)}</p>;
  return term === '' ? null : <NoResult term={term} {...rows} />;
}

/** The search (⌘P; ⌘⇧P on comandos; #584): activities, tasks and the Hive's operations in one box, with scopes. Mounted only while open, so
 * each open starts on an empty field. ↵ opens, ⌘↵ shows in the flow, Tab cycles the scopes, Esc clears the field and then closes. */
export function SearchDialog({ scope: initial, ctx, activities, returnTo, page: first, onClose }: SearchDialogProps) {
  const search = useSearchState(initial, first && { ...first, ctx });
  const { scope, query, page } = search;
  const [selected, setSelected] = useState('');
  const before = useRef(returnTo === undefined ? document.activeElement : returnTo); // Radix gives the focus back to a trigger only, and this dialog has none
  const on = page?.ctx ?? ctx; // the context a row's operation runs in
  const tree = useSearchFiles(ctx.activity?.activity.id); // #133: the open activity's files, read once
  const openFile = useOpenFile();
  const groups = groupsOf(search, ctx, activities, filesOf(tree));
  const rows = new Map(groups.flatMap((group) => group.rows.map((row) => [rowValue(group.id, row), row] as const)));
  const current = rows.get(selected);
  const term = query.trim();
  const onKeyDown = searchKeys({ current, search, ctx: on, root: ctx, onClose });
  const createTask = (): void => { onClose(); ctx.nav.createTask(term); };
  const newActivity = (): void => { onClose(); ctx.nav.startTask({ title: term }); };
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent
        className="top-24 translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-[640px]" showCloseButton={false} aria-describedby={undefined}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // Only while nothing took the focus meanwhile: a picked operation may have opened a terminal, which focuses itself
          const isFree = document.activeElement === null || document.activeElement === document.body;
          if (isFree && before.current instanceof HTMLElement && before.current.isConnected) before.current.focus();
        }}
        onEscapeKeyDown={(e) => { if (query !== '') { e.preventDefault(); search.setQuery(''); } }}
      >
        <DialogTitle className="sr-only">{t('search.title')}</DialogTitle>
        <Command label={t('search.title')} shouldFilter={false} loop value={selected} onValueChange={setSelected} onKeyDown={onKeyDown} className="rounded-none">
          <SearchField value={query} crumb={page?.title} onChange={search.type} />
          {page === undefined && <ScopeBar scope={scope} onScope={search.setScope} />}
          <SkippedNote search={search} read={tree} />
          <CommandList className="max-h-[420px] p-1.5">
            {groups.map((group) => (
              <CommandGroup key={group.id} heading={page?.title ?? t(GROUP_KEY[group.id])}>
                {group.rows.map((row) => {
                  const value = rowValue(group.id, row);
                  return <SearchRowItem key={value} value={value} row={row} state={ctx.state} onSelect={() => openRow(row, on, onClose, search.push, openFile)} />;
                })}
              </CommandGroup>
            ))}
            {groups.length === 0 && !(scope === 'files' && tree?.status === 'loading') && <EmptyList note={filesNote(search, ctx, tree)} term={term} canCreate={page === undefined && scope === 'tasks'} onCreateTask={createTask} onNewActivity={newActivity} />}
          </CommandList>
          <SearchFooter secondary={secondaryOf(current)} isCommand={current?.kind === 'operation'} count={groups.reduce((n, g) => n + g.rows.length, 0)} />
        </Command>
      </DialogContent>
    </Dialog>
  );
}
