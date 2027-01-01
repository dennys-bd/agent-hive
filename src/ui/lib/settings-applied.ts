// What an applied proposal wrote, merged into the Settings form that stayed open (#1411): without it the form's next save would write the old
// values back. Only the four draft keys an item can write. Pure.
import type { LanguageId, SettingsInfo } from '../../types.js';
import { commandDraft } from './settings-commands.js';
import { DEFAULT_FORMATTER_DRAFT, type EditorDraft, editorDraft, emptyLanguageDraft, type FormatterDraft } from './settings-format.js';
import { type SettingsDraft, workspaceDraft } from './settings-form.js';
import { semaphoreDrafts } from './settings-semaphores.js';

export interface SettingsForm { saved: SettingsDraft; draft: SettingsDraft }
interface Row { id: string }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
// Every read generates its rows' ids again, so they never tell a change
const withoutIds = (value: unknown): string => JSON.stringify(value, (key, inner: unknown) => (key === 'id' ? undefined : inner));
const isAlike = (a: unknown, b: unknown): boolean => withoutIds(a) === withoutIds(b);

/** `next`, with what did not change taken from `last`: its ids, by which React keeps a field as it is. */
function settled(last: unknown, next: unknown): unknown {
  if (isAlike(last, next)) return last;
  if (Array.isArray(last) && Array.isArray(next)) return next.map((each: unknown) => last.find((old: unknown) => isAlike(old, each)) ?? each);
  if (!isObject(last) || !isObject(next)) return next;
  return Object.fromEntries(Object.entries(next).map(([key, value]) => [key, settled(last[key], value)]));
}

/** The rows just read, each under the id of the saved row of the same name: the command lines point at workspaces and semaphores by it. */
const withIds = <T extends Row>(rows: readonly T[], saved: readonly T[], nameOf: (row: T) => string | undefined): T[] => rows.map((row) => {
  const old = saved.find((each) => nameOf(each) === nameOf(row));
  return old === undefined ? row : settled(old, { ...row, id: old.id }) as T;
});

/** Three ways: a field the draft left as saved takes the one just read, an edited one stays. A list is taken whole. */
function merged(saved: unknown, draft: unknown, next: unknown): unknown {
  if (isSame(saved, draft)) return next;
  if (!isObject(saved) || !isObject(draft) || !isObject(next)) return draft;
  // next's keys first: unsavedKeys compares text, where the order counts
  const keys = [...new Set([...Object.keys(next), ...Object.keys(draft)])];
  return Object.fromEntries(keys.flatMap((key) => {
    const value = merged(saved[key], draft[key], next[key]);
    return value === undefined ? [] : [[key, value]];
  }));
}

function mergedRows<T extends Row>(saved: readonly T[], draft: readonly T[], next: readonly T[]): readonly T[] {
  if (isSame(saved, draft)) return next;
  const kept = draft.flatMap((row) => {
    const last = saved.find((each) => each.id === row.id);
    const fresh = next.find((each) => each.id === row.id);
    if (last === undefined) return [row]; // added in the form
    return fresh === undefined ? [] : [merged(last, row, fresh) as T];
  });
  return [...kept, ...next.filter((row) => !saved.some((each) => each.id === row.id))];
}

type Tools = Partial<Record<string, FormatterDraft>>;
const withTools = (tools: Tools, all: readonly Tools[]): Tools =>
  ({ ...Object.fromEntries(all.flatMap((each) => Object.keys(each)).map((id) => [id, DEFAULT_FORMATTER_DRAFT])), ...tools });

// A language or a tool with no entry is on its defaults. Written out, or a first edit of one would hide what was applied beside it
function filled(editor: EditorDraft, all: readonly EditorDraft[]): EditorDraft {
  const ids = [...new Set(all.flatMap(({ languages }) => Object.keys(languages)))] as LanguageId[];
  const languages = Object.fromEntries(ids.map((id) => {
    const own = editor.languages[id] ?? emptyLanguageDraft();
    const beside = all.flatMap((each) => each.languages[id] ?? []);
    return [id, { ...own, formatters: withTools(own.formatters, beside.map((l) => l.formatters)), checkers: withTools(own.checkers, beside.map((l) => l.checkers)) }];
  }));
  return { ...editor, languages };
}

function mergedEditor(saved: EditorDraft, draft: EditorDraft, next: EditorDraft): EditorDraft {
  if (isSame(saved, draft)) return next;
  const all = [saved, draft, next];
  return merged(filled(saved, all), filled(draft, all), next) as EditorDraft;
}

/** The form over the settings just read: `saved` takes them, `draft` keeps what the user edited, added and removed. */
export function withApplied(saved: SettingsDraft, draft: SettingsDraft, { config }: SettingsInfo): SettingsForm {
  if (config === undefined) return { saved, draft };
  const commandSemaphores = withIds(semaphoreDrafts(config.commandSemaphores), saved.commandSemaphores, (s) => s.savedName);
  const workspaces = withIds(config.comb.workspaces.map(workspaceDraft), saved.workspaces, (w) => w.savedName);
  const commands = withIds(config.comb.commands.map((c) => commandDraft(c, workspaces, commandSemaphores)), saved.commands, (c) => c.name);
  const editor = settled(saved.editor, editorDraft(config.editor)) as EditorDraft;
  return {
    saved: { ...saved, workspaces, commands, commandSemaphores, editor },
    draft: {
      ...draft, workspaces: [...mergedRows(saved.workspaces, draft.workspaces, workspaces)], commands: [...mergedRows(saved.commands, draft.commands, commands)],
      commandSemaphores: [...mergedRows(saved.commandSemaphores, draft.commandSemaphores, commandSemaphores)], editor: mergedEditor(saved.editor, draft.editor, editor),
    },
  };
}
