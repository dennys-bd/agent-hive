import { MAX_TEXT, STATUS } from '../field-values.js';
import { WireError } from '../read-model/normalize.js';
import type { SourceField, SourceItem, SourceItemValue } from '../read-model/source-items.js';
import { type ClickupTask, isoOfMs, memberName, recordOf, recordsOf, textOf } from './clickup-queries.js';
import type { ClickupFieldDef, ClickupStatus } from './clickup-structure.js';
import { type ItemRows, valuesSigOf } from './item-sync.js';

type Json = Record<string, unknown>;
type Kind = SourceItemValue['kind'];

const LIST = 'List';
const FOLDER = 'Folder';
const PRIORITY = 'Priority';
const DUE = 'Due date'; // #1253: stored so a rule or a filter reads it
const BUILT_IN: readonly (readonly [string, Kind])[] = [[LIST, 'option'], [FOLDER, 'option'], [PRIORITY, 'option'], [DUE, 'date']];
// A custom field of one of these names would be joined with the built-in one's value, so it is not stored
const TAKEN: ReadonlySet<string> = new Set([STATUS, ...BUILT_IN.map(([name]) => name)]);
const KINDS: Readonly<Record<string, Kind>> = {
  short_text: 'text', text: 'text', email: 'text', phone: 'text', url: 'text', number: 'number', currency: 'number', date: 'date',
  drop_down: 'option', labels: 'option', checkbox: 'option', users: 'text',
};

export const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const present = (value: string | undefined): string[] => (value === undefined ? [] : [value]);

/** The kind the sync stores a custom field's values under, or undefined when it stores none: an unknown type or a built-in field's name.
 * The Settings filter options read it too (#1248), so the two name one set of fields. */
export function storedKindOf({ name, type }: Pick<ClickupFieldDef, 'name' | 'type'>): Kind | undefined {
  return TAKEN.has(name) || !Object.hasOwn(KINDS, type) ? undefined : KINDS[type]; // own keys only: a type `constructor` is no kind
}

function numberOf(value: unknown): string | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? String(number) : undefined;
}

// A field's values as text, in ClickUp's order. An unset field has no value, and one of the wrong shape gives none: never a refusal
function scalarsOf({ type, value, type_config: config }: Json): string[] {
  if (type === 'checkbox') return [value === true || value === 'true' ? 'true' : 'false']; // false reads back as unset (probed 2026-12-20)
  if (value === undefined || value === null) return [];
  const options = recordsOf(recordOf(config)?.options);
  const text = typeof value === 'object' ? undefined : String(value); // an object can refuse the conversion, and would stop the whole round
  switch (type) {
    case 'number': case 'currency': return present(numberOf(value));
    case 'date': return present(isoOfMs(value));
    // a task answers the option's orderindex, a write takes its id: both are read
    case 'drop_down': return present(textOf(options.find((o) => o.id === value || (typeof o.orderindex === 'number' && String(o.orderindex) === text))?.name));
    case 'labels': return (Array.isArray(value) ? value : []).flatMap((id) => present(textOf(options.find((o) => o.id === id)?.label)));
    case 'users': return recordsOf(value).flatMap((user) => present(memberName(user)));
    default: return present(textOf(value)?.slice(0, MAX_TEXT));
  }
}

// A folderless List answers a placeholder Folder named "hidden"
function folderOf(task: ClickupTask): Json | undefined {
  const folder = recordOf(task.folder);
  return folder?.hidden === true ? undefined : folder;
}

function valuesOf(task: ClickupTask): SourceItemValue[] {
  const builtIn: [string, Kind, string | undefined][] = [
    [LIST, 'option', textOf(recordOf(task.list)?.name)], [FOLDER, 'option', textOf(folderOf(task)?.name)],
    [PRIORITY, 'option', textOf(recordOf(task.priority)?.priority)], [DUE, 'date', isoOfMs(task.due_date)],
  ];
  const custom = recordsOf(task.custom_fields).flatMap((json): SourceItemValue[] => {
    const [field, type] = [textOf(json.name), textOf(json.type)];
    if (field === undefined || type === undefined) return [];
    const kind = storedKindOf({ name: field, type });
    return kind === undefined ? [] : scalarsOf(json).map((value) => ({ field, kind, value }));
  });
  return [...builtIn.flatMap(([field, kind, value]): SourceItemValue[] => (value === undefined ? [] : [{ field, kind, value }])), ...custom];
}

// Both sides of a dependency answer the same row (findings §4): taskId waits on dependsOn. Sorted, so ClickUp's order never rewrites a row
export function dependenciesOf(task: ClickupTask): { taskId: string; dependsOn: string }[] {
  return recordsOf(task.dependencies).flatMap((d) => {
    const [taskId, dependsOn] = [textOf(d.task_id), textOf(d.depends_on)];
    return taskId === undefined || dependsOn === undefined ? [] : [{ taskId, dependsOn }];
  }).sort((a, b) => byText(a.taskId, b.taskId) || byText(a.dependsOn, b.dependsOn));
}

// A link names its two tasks, and which is which depends on who made it
export function linkedIdsOf(id: string, task: ClickupTask): string[] {
  const others = recordsOf(task.linked_tasks).flatMap((link) => present([link.task_id, link.link_id].map(textOf).find((other) => other !== undefined && other !== id)));
  return [...new Set(others)].sort(byText);
}

function dataOf(id: string, task: ClickupTask): SourceItem['data'] {
  const status = recordOf(task.status);
  return {
    title: textOf(task.name) ?? '', body: textOf(task.markdown_description) ?? '',
    status: textOf(status?.status) ?? null, statusType: textOf(status?.type) ?? null,
    listId: textOf(recordOf(task.list)?.id) ?? null, folderId: textOf(folderOf(task)?.id) ?? null, spaceId: textOf(recordOf(task.space)?.id) ?? null,
    assignees: recordsOf(task.assignees).flatMap((user) => present(memberName(user))),
    labels: recordsOf(task.tags).flatMap((tag) => present(textOf(tag.name))),
    dependencies: dependenciesOf(task), linkedIds: linkedIdsOf(id, task), createdAt: isoOfMs(task.date_created) ?? null,
  };
}

/** One task as its rows. Without an id or date_updated it throws: the caller maps before its transaction, so a half-stored round never happens.
 * Dependencies and links live in data, not in source_relations: there the replace rule sees a change that leaves date_updated alone. */
export function clickupItemOf(source: string, scope: string, task: ClickupTask): ItemRows {
  const id = textOf(task.id);
  const updatedAt = isoOfMs(task.date_updated);
  if (id === undefined) throw new WireError('clickup task id');
  if (updatedAt === undefined) throw new WireError('clickup task date_updated');
  const values = valuesOf(task);
  return {
    item: {
      source, nodeId: id, scope, key: textOf(task.custom_id) ?? `CU-${id}`, updatedAt, valuesSig: valuesSigOf(values),
      parentId: textOf(task.parent) ?? null, parentKey: null, parentTitle: null, contentId: null, data: dataOf(id, task),
    },
    values,
  };
}

/** The rows setFields stores: Status first with the scope's union, the built-in fields, then each custom field the mapping can give a value,
 * once by name. A task answers its unset fields too, so the tasks name the scope's fields with no request per List. */
export function fieldRowsOf(statuses: readonly ClickupStatus[], tasks: readonly ClickupTask[]): SourceField[] {
  const custom = new Map<string, Kind>();
  for (const json of tasks.flatMap((task) => recordsOf(task.custom_fields))) {
    const [name, type] = [textOf(json.name), textOf(json.type)];
    const kind = name === undefined || type === undefined ? undefined : storedKindOf({ name, type });
    if (name !== undefined && kind !== undefined && !custom.has(name)) custom.set(name, kind);
  }
  return [
    { name: STATUS, kind: 'option', options: statuses.map((s) => s.name) },
    ...BUILT_IN.map(([name, kind]): SourceField => ({ name, kind, options: null })),
    ...[...custom].map(([name, kind]): SourceField => ({ name, kind, options: null })),
  ];
}
