import { checkValue, ItemNotOnSourceError, PartialWriteError } from '../field-values.js';
import type { FieldValue, FieldWrite, ItemField, ProjectItem, ReadOptions, SourceItem } from '../types.js';
import { ClickupHttpError, isNotFound } from './clickup-fetch.js';
import { customBody, msOfValue, peopleDiff, zoneOf } from './clickup-field-kinds.js';
import { type ClickupFieldRead, type ClickupSurroundings, fieldReads, PRIORITIES } from './clickup-field-reads.js';
import { addTag, type ClickupCall, type ClickupTask, clearCustomField, putTask, readTask, recordOf, removeTag, setCustomField, textOf } from './clickup-queries.js';
import { readListStatuses, readMembers, readTags } from './clickup-structure.js';

/** What a write stores (#1253): the project row, and the entry when the task is a listed one of this scope. */
export interface ClickupKept { row: ProjectItem; entry?: SourceItem }
/** What the field reads and writes run on: the team's call, the user's timezone and the adapter's own store and move. */
export interface ClickupFieldsContext {
  call: ClickupCall;
  team: string;
  timezone(): Promise<string | undefined>;
  keep(task: ClickupTask): Promise<ClickupKept>;
  move(itemId: string, column: string): Promise<ClickupTask>; // setColumn's move, answering the task it re-read
  now(): number;
}
export interface ClickupFields {
  fieldsOf(itemId: string, options?: ReadOptions): Promise<ItemField[]>;
  setField(itemId: string, name: string, value: FieldValue): Promise<FieldWrite>;
}

interface Read { task: ClickupTask; around: ClickupSurroundings; zone: string }
interface Remembered { at: number; read: Read }

const REMEMBERED_MS = 10_000; // the route's fresh read, just before its write, saves the write a read of four requests
const DENIED: ReadonlySet<number> = new Set([401, 403, 404]);
const FIELD_WORDS: Readonly<Record<string, string>> = { FIELD_010: 'a URL', FIELD_015: 'an email address', FIELD_016: 'a phone number with its country code' };
const NO_ACCESS = 'ITEM_087';
const SLASH = '/';
const CLIENT_ERROR = { min: 400, max: 499 };

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const idOf = (value: unknown): string => textOf(recordOf(value)?.id) ?? '';
const keyOf = (task: ClickupTask, itemId: string): string => textOf(task.custom_id) ?? `CU-${itemId}`;
const names = (value: FieldValue): string[] => (Array.isArray(value) ? value : []);

// Members and tags hidden from this user leave the panel up, their fields read-only; any other failure is the caller's
async function orDenied<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof ClickupHttpError && DENIED.has(err.status)) return undefined;
    throw err;
  }
}

// A task ClickUp no longer has is the route's 404, as on the other sources
async function readOwnTask(ctx: ClickupFieldsContext, itemId: string): Promise<ClickupTask> {
  try {
    return await readTask(ctx.call, itemId);
  } catch (err) {
    if (isNotFound(err)) throw new ItemNotOnSourceError(itemId);
    throw err;
  }
}

// Its own List's statuses, the team's members and its own Space's tags, in parallel
async function aroundOf(ctx: ClickupFieldsContext, task: ClickupTask): Promise<ClickupSurroundings> {
  const [statuses, members, tags] = await Promise.all([
    readListStatuses(ctx.call, idOf(task.list)), orDenied(readMembers(ctx.call, ctx.team)), orDenied(readTags(ctx.call, idOf(task.space))),
  ]);
  return { statuses, ...(members === undefined ? {} : { members }), ...(tags === undefined ? {} : { tags }) };
}

async function readAll(ctx: ClickupFieldsContext, itemId: string): Promise<Read> {
  const task = await readOwnTask(ctx, itemId);
  const [around, timezone] = await Promise.all([aroundOf(ctx, task), ctx.timezone().catch(() => undefined)]);
  return { task, around, zone: zoneOf(timezone) };
}

const isMoved = (before: ClickupTask, after: ClickupTask): boolean => idOf(before.list) !== idOf(after.list) || idOf(before.space) !== idOf(after.space);

// ClickUp's text never reaches the message: the status and the ECODE say what it refused
function refusal(err: unknown, found: ClickupFieldRead): unknown {
  if (!(err instanceof ClickupHttpError) || err.status < CLIENT_ERROR.min || err.status > CLIENT_ERROR.max) return err;
  const name = found.field.name;
  const code = `HTTP ${err.status}${err.ecode === undefined ? '' : `, ${err.ecode}`}`;
  if (found.write.kind === 'custom') {
    const words = err.ecode !== undefined && Object.hasOwn(FIELD_WORDS, err.ecode) ? FIELD_WORDS[err.ecode] : undefined;
    // the plan limit's own answer was never seen (spec, probes): any other refusal of a custom field may be it
    return new Error(words === undefined ? `ClickUp refused the change to "${name}" (${code}). On the Free plan, the workspace's custom field uses may be spent` : `"${name}" takes ${words}`);
  }
  if (err.ecode === NO_ACCESS) return new Error('one of these people has no access to the task in ClickUp');
  return new Error(`ClickUp refused the change to "${name}" (${code})`);
}

async function reread(ctx: ClickupFieldsContext, itemId: string, before: Read, name: string, moved?: ClickupTask): Promise<FieldWrite> {
  let task = moved;
  if (task === undefined) {
    try {
      task = await readTask(ctx.call, itemId);
    } catch (err) {
      throw new Error(`"${name}" was saved, but the task could not be read again: ${errorMessage(err)}`);
    }
  }
  // a task moved to another List or Space meanwhile has that one's statuses and tags
  const around = isMoved(before.task, task) ? await aroundOf(ctx, task) : before.around;
  const kept = await ctx.keep(task);
  return { fields: fieldReads(task, around, before.zone).map((r) => r.field), row: kept.row, ...(kept.entry === undefined ? {} : { entry: kept.entry }) };
}

// One call per tag, in turn: a failure after the first leaves some written, so the task is read again and answered with the error
async function writeTags(ctx: ClickupFieldsContext, itemId: string, before: Read, found: ClickupFieldRead, current: readonly string[], wanted: readonly string[]): Promise<void> {
  const adds = wanted.filter((tag) => !current.includes(tag));
  const removes = current.filter((tag) => !wanted.includes(tag));
  const slashed = [...adds, ...removes].find((tag) => tag.includes(SLASH));
  if (slashed !== undefined) throw new Error(`the tag "${slashed}" has a "/", which ClickUp's API cannot change`);
  const steps = [...adds.map((tag) => () => addTag(ctx.call, itemId, tag)), ...removes.map((tag) => () => removeTag(ctx.call, itemId, tag))];
  for (const [index, step] of steps.entries()) {
    try {
      await step();
    } catch (err) {
      if (index === 0) throw err;
      throw new PartialWriteError(errorMessage(refusal(err, found)), await reread(ctx, itemId, before, found.field.name));
    }
  }
}

function dueBody(value: FieldValue, zone: string): Record<string, unknown> {
  if (value === null) return { due_date: null, due_date_time: false };
  const { ms, hasTime } = msOfValue(String(value), zone);
  return { due_date: ms, due_date_time: hasTime };
}

// The write of one field by its kind; Status answers the task its move re-read, the others nothing
async function write(ctx: ClickupFieldsContext, itemId: string, before: Read, found: ClickupFieldRead, value: FieldValue): Promise<ClickupTask | undefined> {
  const how = found.write;
  switch (how.kind) {
    case 'status': return ctx.move(itemId, String(value));
    case 'tags': return writeTags(ctx, itemId, before, found, how.current, names(value)).then(() => undefined);
    case 'assignees': return putTask(ctx.call, itemId, { assignees: peopleDiff(how.members, how.current, names(value)) }).then(() => undefined);
    case 'priority': return putTask(ctx.call, itemId, { priority: value === null ? null : PRIORITIES.indexOf(String(value)) + 1 }).then(() => undefined);
    case 'due': return putTask(ctx.call, itemId, dueBody(value, before.zone)).then(() => undefined);
    case 'custom': {
      const body = customBody(how.read, value, before.zone); // a refusal throws here, before the call
      await (body === null ? clearCustomField(ctx.call, itemId, how.read.id) : setCustomField(ctx.call, itemId, how.read.id, body));
      return undefined;
    }
    case 'none': throw new Error(`"${found.field.name}" cannot be changed from the Hive`);
  }
}

function recall(remembered: Map<string, Remembered>, itemId: string, now: number): Read | undefined {
  const kept = remembered.get(itemId);
  remembered.delete(itemId); // once: a second write reads again
  return kept !== undefined && now - kept.at <= REMEMBERED_MS ? kept.read : undefined;
}

async function setField(ctx: ClickupFieldsContext, remembered: Map<string, Remembered>, itemId: string, name: string, value: FieldValue): Promise<FieldWrite> {
  const before = recall(remembered, itemId, ctx.now()) ?? (await readAll(ctx, itemId));
  // the built-in fields come first, and a shared custom name is read-only, so the first by name is the one to write
  const found = fieldReads(before.task, before.around, before.zone).find((r) => r.field.name === name);
  if (found === undefined) throw new Error(`"${name}" is not a field of ${keyOf(before.task, itemId)}`);
  const checked = checkValue(found.field, value);
  if ('error' in checked) throw new Error(checked.error);
  let moved: ClickupTask | undefined;
  try {
    moved = await write(ctx, itemId, before, found, checked.value);
  } catch (err) {
    throw refusal(err, found);
  }
  return reread(ctx, itemId, before, name, moved);
}

/** #1253, the #686 contract: fields read live, a fresh read remembered for the write that follows it, and a write re-reading only the task. */
export function createClickupFields(ctx: ClickupFieldsContext): ClickupFields {
  const remembered = new Map<string, Remembered>();
  return {
    fieldsOf: async (itemId, options) => {
      const read = await readAll(ctx, itemId);
      for (const [id, kept] of remembered) if (ctx.now() - kept.at > REMEMBERED_MS) remembered.delete(id); // an expired read is dropped here
      if (options?.fresh) remembered.set(itemId, { at: ctx.now(), read });
      return fieldReads(read.task, read.around, read.zone).map((r) => r.field);
    },
    setField: (itemId, name, value) => setField(ctx, remembered, itemId, name, value),
  };
}
