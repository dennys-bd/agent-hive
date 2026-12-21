import { STATUS } from '../field-values.js';
import type { FieldValue, ItemField } from '../types.js';
import { type Choice, type CustomRead, customRead, dateValue, msOf, peopleOf } from './clickup-field-kinds.js';
import { type ClickupTask, isTagWritable, recordOf, recordsOf, textOf } from './clickup-queries.js';
import type { ClickupEntry, ClickupStatus } from './clickup-structure.js';

/** What a task's fields are read with, past the task (#1253). members or tags absent: ClickUp refused them to this user. */
export interface ClickupSurroundings { statuses: ClickupStatus[]; members?: ClickupEntry[]; tags?: string[] }
/** How a field is written, with what its write needs from the read. */
export type FieldWriteKind =
  | { kind: 'status' } | { kind: 'tags'; current: string[] } | { kind: 'assignees'; current: Choice[]; members: Choice[] }
  | { kind: 'priority' } | { kind: 'due' } | { kind: 'custom'; read: CustomRead } | { kind: 'none' };
export interface ClickupFieldRead { field: ItemField; write: FieldWriteKind }

const TAGS = 'Tags';
const ASSIGNEES = 'Assignees';
const PRIORITY = 'Priority';
const DUE = 'Due date';
const LIST = 'List';
const FOLDER = 'Folder';
export const PRIORITIES: readonly string[] = ['urgent', 'high', 'normal', 'low']; // ClickUp's 1 to 4
const BUILT_IN: ReadonlySet<string> = new Set([STATUS, TAGS, ASSIGNEES, PRIORITY, DUE, LIST, FOLDER]);
const NONE: FieldWriteKind = { kind: 'none' };

const dedupe = (names: readonly string[]): string[] => [...new Set(names)];
const shown = (name: string, type: ItemField['type'], value: FieldValue): ClickupFieldRead => ({ field: { name, type, value, readOnly: true }, write: NONE });

// The List's statuses, and the task's own when the List no longer has it, so the editor shows where it is
function statusRead(task: ClickupTask, statuses: readonly ClickupStatus[]): ClickupFieldRead {
  const value = textOf(recordOf(task.status)?.status) ?? null;
  const options = dedupe([...statuses.map((s) => s.name), ...(value === null ? [] : [value])]);
  return { field: { name: STATUS, type: 'singleSelect', value, options }, write: { kind: 'status' } };
}

// The Space's tags only: a new one would be created in the Space, which this delivery leaves out. One isTagWritable refuses is not offered: ClickUp's
// API cannot add or remove it, so only one the task already has is listed
function tagsRead(task: ClickupTask, tags: readonly string[] | undefined): ClickupFieldRead {
  const current = recordsOf(task.tags).flatMap((t) => textOf(t.name) ?? []);
  if (tags === undefined) return shown(TAGS, 'labels', current);
  return { field: { name: TAGS, type: 'labels', value: current, options: dedupe([...tags.filter(isTagWritable), ...current]) }, write: { kind: 'tags', current } };
}

function assigneesRead(task: ClickupTask, members: readonly ClickupEntry[] | undefined): ClickupFieldRead {
  const current = peopleOf(task.assignees);
  const value = current.map((c) => c.label);
  if (members === undefined) return shown(ASSIGNEES, 'assignees', value);
  const choices = members.map((m) => ({ id: m.id, label: m.name }));
  return { field: { name: ASSIGNEES, type: 'assignees', value, options: dedupe(choices.map((c) => c.label)) }, write: { kind: 'assignees', current, members: choices } };
}

function dueRead(task: ClickupTask, zone: string): ClickupFieldRead {
  const ms = msOf(task.due_date);
  const value = ms === undefined ? null : dateValue(ms, zone, task.due_date_time === true);
  return { field: { name: DUE, type: 'datetime', value, isTimeOptional: true }, write: { kind: 'due' } };
}

function folderName(task: ClickupTask): string | null {
  const folder = recordOf(task.folder);
  return folder?.hidden === true ? null : (textOf(folder?.name) ?? null); // a List outside any Folder sits in a hidden one
}

// A name a built-in field or another custom field also has would write a guess: shown, never written. An unset type the panel cannot write is hidden
function customReads(task: ClickupTask, zone: string, members: readonly ClickupEntry[] | undefined): ClickupFieldRead[] {
  const reads = recordsOf(task.custom_fields).flatMap((json) => customRead(json, zone, members) ?? []).filter((r) => !(r.field.type === 'other' && r.field.value === null));
  const names = reads.map((r) => r.field.name);
  const isShared = (name: string): boolean => BUILT_IN.has(name) || names.indexOf(name) !== names.lastIndexOf(name);
  return reads.map((read): ClickupFieldRead => {
    const { name, type, value } = read.field;
    return isShared(name) || read.field.readOnly ? shown(name, type, value) : { field: read.field, write: { kind: 'custom', read } };
  });
}

/** A task's fields in the panel's order (#1253): Status, the task's own fields, then its custom fields, the unset ones included. */
export function fieldReads(task: ClickupTask, around: ClickupSurroundings, zone: string): ClickupFieldRead[] {
  return [
    statusRead(task, around.statuses), tagsRead(task, around.tags), assigneesRead(task, around.members),
    { field: { name: PRIORITY, type: 'singleSelect', value: textOf(recordOf(task.priority)?.priority) ?? null, options: [...PRIORITIES] }, write: { kind: 'priority' } },
    dueRead(task, zone), shown(LIST, 'other', textOf(recordOf(task.list)?.name) ?? null), shown(FOLDER, 'other', folderName(task)),
    ...customReads(task, zone, around.members),
  ];
}
