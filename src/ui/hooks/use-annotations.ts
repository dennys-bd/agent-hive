import { type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentAnnotation } from '../../reviewer';
import { parseTemplate } from '../../template';
import { type LintAnnotation, lintTemplate } from '../../template-lint';
import type { CatalogueItem, LintInputRead, VariableValue } from '../../types';
import type { ItemEditor, WriteResult } from '@/hooks/use-item-editor';
import { fileKeyOf, itemKeyOf, type Review, ReviewerContext, type Scope, useReviewer } from '@/hooks/use-reviewer';
import type { MessageKey } from '@/i18n';
import { agentFixOf, fixOf } from '@/lib/annotation-fix';
import { getJson, sendJson } from '@/lib/api';
import { HIVE_ORIGIN } from '@/lib/plugins';
import { renderFor, type WorkspaceRenders } from '@/lib/workspace-values';
import { writeGlobalValue, writeWorkspaceValue } from '@/lib/workspace-variables-api';
import { isMarkdown } from '@/lib/template-view';

/** An annotation the editor shows (#329): the lint's, or the template reviewer's, which carries source: 'agent' (#328). */
export type EditorAnnotation = LintAnnotation | AgentAnnotation;
export const isAgent = (a: EditorAnnotation): a is AgentAnnotation => 'source' in a;
/** The check an annotation's keys name: the agent's has none, so `agent` stands in. */
export const checkOf = (a: EditorAnnotation): string => (isAgent(a) ? 'agent' : a.check);

/** The open file's annotations (#327, ui.annotations): what the text, the map, the variables pane and the head's counter show; the reviewer
 * menu (4.3) and the assist footer (4.5) read it too. */
export interface Annotations {
  list: readonly EditorAnnotation[]; // the open file's, not dismissed: the lint's, then the agent's
  values: WorkspaceRenders; // #621, #742: each workspace's variables and built-ins from the lint input, which the preview, a chain's reach and the pane read
  writeValue(workspace: string, name: string, value: VariableValue | undefined): Promise<MessageKey | undefined>; // #621: through its route; the pane shows the answer's error
  writeGlobal(name: string, value: VariableValue | undefined): Promise<MessageKey | undefined>; // #1173: through its route; the form shows the answer's error
  review: Review; // the reviewer's setting, run and failure (#329)
  open?: EditorAnnotation; // the card shown
  revealed?: { line: number; n: number }; // the source line openAt last revealed; n changes on every reveal, so one line twice reveals twice
  canDismiss: boolean; // the dismissed keys are read: a write before would replace the server's list
  error?: MessageKey; // a dismissal not saved, or a fix the edit refused
  openAt(annotation: EditorAnnotation): void; // reveals its line and opens its card
  next(): void; // the one after the open one (or the first), cycling
  close(): void;
  dismiss(annotation: EditorAnnotation): void;
  apply(annotation: EditorAnnotation): void; // only when hasFix(annotation)
}

interface Dismissed { server: readonly string[]; shown: readonly string[] } // server: the last list the server answered
type Lists = Readonly<Record<string, Dismissed>>;
interface FileNote<T> { file: string; value: T }
interface Failure { item: string; dismissal: string } // the dismissal a write did not save, under its item
interface Ledger { latest: RefObject<Lists>; put(key: string, list: Dismissed): void; setFailed(update: (last: Failure | undefined) => Failure | undefined): void }

const NONE: readonly LintAnnotation[] = [];
const EMPTY_INPUT: LintInputRead = { catalogue: [], scripts: [], variables: {}, globals: {}, builtIns: {} };
const FIX_STALE: MessageKey = 'plugins.annotations.fixStale';
const VALUE_FAILED: MessageKey = 'plugins.variables.workspaceValueFailed';
const GLOBAL_FAILED: MessageKey = 'plugins.variables.globalValueFailed';
type SetGlobals = (globals: Record<string, VariableValue>) => void;
type SetVariables = (workspace: string, variables: Record<string, VariableValue>) => void;
const MAX_KEYS = 1000; // server-plugins.ts's MAX_DISMISSED: that module is the server's
// What apply writes: the lint's edit, an agent fix's new text, 'stale' once that fix's span left its line (#981), nothing for an advice
function writeOf(annotation: EditorAnnotation, text: string): WriteResult | 'stale' | undefined {
  if (!isAgent(annotation)) return fixOf(annotation, text);
  if (annotation.kind !== 'fix') return undefined;
  const next = agentFixOf(annotation, text);
  return next === undefined ? 'stale' : { ok: true, text: next };
}
const idOf = (a: EditorAnnotation): string => `${a.line}\0${checkOf(a)}\0${a.title}`;
const isKeys = (value: unknown): value is string[] => Array.isArray(value) && value.every((key) => typeof key === 'string');
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const isLintInput = (value: unknown): value is LintInputRead =>
  isRecord(value) && Array.isArray(value.catalogue) && Array.isArray(value.scripts) && isRecord(value.variables) && isRecord(value.globals) && isRecord(value.builtIns);
function dismissedUrl(id: string, version?: string | null): string {
  const base = `/api/items/${encodeURIComponent(id)}/dismissed`;
  return version === undefined || version === null ? base : `${base}?${new URLSearchParams({ version })}`;
}

/** A dismissal's key (#327): the line number is left out, so a moved line keeps it, and any edit of the line's text drops it. */
export const dismissalKey = (path: string, a: EditorAnnotation, lines: readonly string[]): string =>
  `${path}\0${checkOf(a)}\0${a.title}\0${(lines[a.line - 1] ?? '').replace(/\r$/, '')}`;

// Only a Hive item's markdown file is linted, and never under "view as": the preview's lines are not the template's
function scopeOf({ item, read, path, viewAs }: ItemEditor): Scope | undefined {
  if (item === undefined || item.origin !== HIVE_ORIGIN || read === undefined || read.item.id !== item.id) return undefined;
  if (path === undefined || !isMarkdown(path) || viewAs !== undefined) return undefined;
  return { id: item.id, version: read.version, path };
}

// The catalogue's variables, the plugin's scripts and each workspace's values (#621), read once and again when the catalogue changes; a
// failed read lints against nothing. A workspace value the pane saved replaces that workspace's values here, so nothing waits on a read
function useLintInput(items: readonly CatalogueItem[] | undefined): { input: LintInputRead; setVariables: SetVariables; setGlobals: SetGlobals } {
  const [input, setInput] = useState<LintInputRead>(EMPTY_INPUT);
  useEffect(() => {
    if (items === undefined) return undefined;
    let live = true;
    const fail = (reason: unknown): void => {
      if (!live) return;
      console.error('annotations: the lint input did not load; linting with no catalogue and no scripts', reason);
      setInput(EMPTY_INPUT);
    };
    getJson<unknown>('/api/lint-input').then((read) => { if (!live) return; if (isLintInput(read)) setInput(read); else fail(read); }, fail);
    return () => { live = false; };
  }, [items]);
  const setVariables = useCallback<SetVariables>((workspace, variables) => {
    setInput((last) => ({ ...last, variables: { ...last.variables, [workspace]: variables } }));
  }, []);
  const setGlobals = useCallback<SetGlobals>((globals) => setInput((last) => ({ ...last, globals })), []);
  return { input, setVariables, setGlobals };
}

// #621: a workspace's value through its route. The answer replaces that workspace's values, so the lint, the preview and the pane read it at
// once; a refusal keeps the values and answers the pane's error
async function sendValue(workspace: string, name: string, value: VariableValue | undefined, setVariables: SetVariables): Promise<MessageKey | undefined> {
  try {
    const answer: unknown = await writeWorkspaceValue(workspace, name, value);
    if (!isRecord(answer) || !isRecord(answer.variables)) throw new Error('the answer holds no variables');
    setVariables(workspace, answer.variables as Record<string, VariableValue>);
    return undefined;
  } catch (err) {
    console.error(`annotations: ${name} of ${workspace} was not saved`, err);
    return VALUE_FAILED;
  }
}

// #1173: a global value through its route; the answer replaces the global values, so the lint, the preview and the pane read it at once
async function sendGlobal(name: string, value: VariableValue | undefined, setGlobals: SetGlobals): Promise<MessageKey | undefined> {
  try {
    const answer: unknown = await writeGlobalValue(name, value);
    if (!isRecord(answer) || !isRecord(answer.variables)) throw new Error('the answer holds no variables');
    setGlobals(answer.variables as Record<string, VariableValue>);
    return undefined;
  } catch (err) {
    console.error(`annotations: the global ${name} was not saved`, err);
    return GLOBAL_FAILED;
  }
}

function useLint(item: CatalogueItem | undefined, text: string, input: LintInputRead, workspaces: readonly string[]): readonly LintAnnotation[] {
  const origin = item?.origin;
  const kind = item?.kind;
  const name = item?.name;
  return useMemo(() => {
    if (origin === undefined || kind === undefined || name === undefined) return NONE;
    return lintTemplate(parseTemplate(text), { self: { origin, kind, name }, catalogue: input.catalogue, workspaces: workspaces.map((w) => renderFor(input, w)), scripts: input.scripts });
  }, [origin, kind, name, text, input, workspaces]);
}

// One PUT of the item's latest list. A failure takes back only its own dismissal: the ones queued behind it stay and are still sent, and the
// error stays until a write carrying the failed one succeeds
async function sendLatest(target: Pick<Scope, 'id' | 'version'>, dismissal: string, ledger: Ledger): Promise<void> {
  const key = itemKeyOf(target);
  // ponytail: past the server's cap the oldest dismissals go; a prune of keys no line matches any more if that ever bites
  const keys = (ledger.latest.current[key]?.shown ?? []).slice(-MAX_KEYS);
  try {
    const answer = await sendJson<unknown>('PUT', dismissedUrl(target.id), { version: target.version, keys });
    const server = isKeys(answer) ? answer : keys;
    ledger.put(key, { server, shown: ledger.latest.current[key]?.shown ?? server });
    ledger.setFailed((last) => (last !== undefined && last.item === key && keys.includes(last.dismissal) ? undefined : last));
  } catch (err) {
    console.error(`annotations: a dismissal of ${target.id} was not saved`, err);
    const now = ledger.latest.current[key];
    if (now !== undefined) ledger.put(key, { server: now.server, shown: now.shown.filter((shown) => shown !== dismissal) });
    ledger.setFailed(() => ({ item: key, dismissal }));
  }
}

// The open item version's dismissed keys. A dismissal shows at once; the writes go one at a time, each sending the latest list, so two quick
// dismissals never lose one
function useDismissed(scope: Scope | undefined): { shown?: readonly string[]; hasFailed: boolean; add(dismissal: string): void } {
  const [lists, setLists] = useState<Lists>({});
  const [failed, setFailed] = useState<Failure>(); // the last dismissal not saved
  const latest = useRef<Lists>({}); // the lists as the writes build them, ahead of a render
  const queue = useRef<Promise<void>>(Promise.resolve());
  const put = useCallback((key: string, list: Dismissed): void => {
    latest.current = { ...latest.current, [key]: list };
    setLists(latest.current);
  }, []);
  const key = scope && itemKeyOf(scope);
  const id = scope?.id;
  const version = scope?.version;
  useEffect(() => {
    if (key === undefined || id === undefined || version === undefined || latest.current[key] !== undefined) return undefined;
    let live = true;
    getJson<unknown>(dismissedUrl(id, version)).then(
      (keys) => { if (live && isKeys(keys)) put(key, { server: keys, shown: keys }); },
      (err: unknown) => console.error(`annotations: the dismissals of ${id} did not load`, err),
    );
    return () => { live = false; };
  }, [key, id, version, put]);
  const add = (dismissal: string): void => {
    const list = key === undefined ? undefined : latest.current[key];
    if (scope === undefined || key === undefined || list === undefined || list.shown.includes(dismissal)) return;
    put(key, { ...list, shown: [...list.shown, dismissal] });
    const target = { id: scope.id, version: scope.version };
    queue.current = queue.current.then(() => sendLatest(target, dismissal, { latest, put, setFailed }));
  };
  return { shown: key === undefined ? undefined : lists[key]?.shown, hasFailed: key !== undefined && failed?.item === key, add };
}

// The open card and the last reveal, both kept per file: another file's never shows here
function useOpenCard(file: string | undefined, list: readonly EditorAnnotation[]) {
  const [opened, setOpened] = useState<FileNote<string>>();
  const [revealed, setRevealed] = useState<FileNote<{ line: number; n: number }>>();
  const open = file !== undefined && opened !== undefined && opened.file === file ? list.find((a) => idOf(a) === opened.value) : undefined;
  const close = useCallback((): void => setOpened(undefined), []); // the Esc listener depends on it
  const openAt = (annotation: EditorAnnotation): void => {
    if (file === undefined) return;
    setOpened({ file, value: idOf(annotation) });
    setRevealed((last) => ({ file, value: { line: annotation.line, n: (last?.value.n ?? 0) + 1 } }));
  };
  return { open, openAt, close, revealed: revealed !== undefined && revealed.file === file ? revealed.value : undefined };
}

/** The open file's annotations (#327): linted on every change of its buffer, the reviewer's after the lint's (#329), its dismissals left out, one card open at a time. */
export function useAnnotations(editor: ItemEditor, items: readonly CatalogueItem[] | undefined, workspaces: readonly string[]): Annotations {
  const scope = scopeOf(editor);
  const path = scope?.path;
  const text = path === undefined ? '' : editor.textOf(path);
  const { input, setVariables, setGlobals } = useLintInput(items);
  const linted = useLint(scope === undefined ? undefined : editor.item, text, input, workspaces);
  const saved = path === undefined ? undefined : editor.read?.files.find((file) => file.path === path)?.text;
  const { config, save } = useContext(ReviewerContext);
  const reviewer = useReviewer(scope, text, saved, config, save); // #329: off, its list is empty
  const all = useMemo<readonly EditorAnnotation[]>(() => (reviewer.list.length === 0 ? linted : [...linted, ...reviewer.list]), [linted, reviewer.list]);
  const { shown, hasFailed, add } = useDismissed(scope);
  const lines = useMemo(() => text.split('\n'), [text]);
  const list = useMemo(() => {
    if (path === undefined || shown === undefined || shown.length === 0) return all;
    const hidden = new Set(shown);
    return all.filter((a) => !hidden.has(dismissalKey(path, a, lines)));
  }, [all, shown, path, lines]);
  const file = scope && fileKeyOf(scope);
  const card = useOpenCard(file, list);
  const [refused, setRefused] = useState<FileNote<MessageKey>>();
  const fixError = refused !== undefined && refused.file === file ? refused.value : undefined;
  return {
    list, values: input, writeValue: (workspace, name, value) => sendValue(workspace, name, value, setVariables),
    writeGlobal: (name, value) => sendGlobal(name, value, setGlobals), review: reviewer.review, open: card.open, revealed: card.revealed, canDismiss: shown !== undefined,
    error: hasFailed ? 'plugins.annotations.dismissFailed' : fixError,
    openAt: card.openAt, close: card.close,
    next: () => {
      if (list.length === 0) return;
      const at = card.open === undefined ? -1 : list.indexOf(card.open);
      card.openAt(list[(at + 1) % list.length]);
    },
    dismiss: (annotation) => {
      if (path === undefined) return;
      if (card.open === annotation) card.close();
      add(dismissalKey(path, annotation, lines));
    },
    // The fix goes through applyEdit, as the variables pane writes: saved at once when the buffer was clean. A stale agent fix writes
    // nothing and its card stays open: the user dismisses it or reviews again (#981)
    apply: (annotation) => {
      const result = writeOf(annotation, text);
      if (result === undefined || file === undefined) return;
      const key = result === 'stale' ? FIX_STALE : editor.applyEdit(result);
      setRefused(key === undefined ? undefined : { file, value: key });
      if (key === undefined) card.close();
    },
  };
}
