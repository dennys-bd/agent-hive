import { WireError } from '../read-model/normalize.js';
import { ClickupHttpError } from './clickup-fetch.js';
import { commentToMarkdown } from './clickup-comments.js';
import { arrayAt, type Json, MAX_PAGES, recordAt, textAt } from './jira-queries.js';

/** One call to ClickUp's API, path from /v2 on. #1247 binds it from clickupFetch, so the team's credential stays in the transport. */
export type ClickupCall = (path: string, init?: RequestInit) => Promise<unknown>;
/** What a source reads: one Space, Folder or List, by ClickUp's id. */
export interface ClickupScope { kind: 'space' | 'folder' | 'list'; id: string }
/** A task as ClickUp answers it; the mapping (clickup-item.ts) checks every field it reads. */
export type ClickupTask = Json;
/** created as UTC ISO, body as Markdown. Threaded replies are not read. */
export interface ClickupComment { id: string; author: string | null; created: string; body: string }
/** Both orders come newest first. updatedSince is inclusive in practice (findings §2); archived answers only the archived tasks. maxPages ends
 * the read there, with what it has (#1248): Settings samples a scope, a sync reads it whole. */
export interface TaskQuery { orderBy: 'created' | 'updated'; updatedSince?: number; archived?: boolean; maxPages?: number }

/** What a ClickUp id looks like: the config parser checks the ids it keeps by it too (#1247). */
export const ID = /^[A-Za-z0-9_-]+$/;
const MS = /^-?\d{1,14}$/; // up to the year 5138: a longer one would not fit an ISO date of four digits, which the store compares as text
const SCOPE_FILTER = { space: 'space_ids[]', folder: 'project_ids[]', list: 'list_ids[]' } as const; // a Folder was a project once, in ClickUp's API too
const MARKDOWN = 'include_markdown_description=true';

// Lenient readers: a value of the wrong shape is no value, never a refusal
export const recordOf = (value: unknown): Json | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined);
export const recordsOf = (value: unknown): Json[] => (Array.isArray(value) ? value.map(recordOf).filter((r): r is Json => r !== undefined) : []);
export const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** A ClickUp date, milliseconds as a string, as UTC ISO: the store compares dates as text. */
export function isoOfMs(value: unknown): string | undefined {
  const text = typeof value === 'number' ? String(value) : value;
  return typeof text === 'string' && MS.test(text) ? new Date(Number(text)).toISOString() : undefined;
}

/** A member's name: an invited user has no username yet. Every reader names a member through here, so a filter option matches a stored value. */
export function memberName(user: unknown): string | undefined {
  const member = recordOf(user);
  return textOf(member?.username) ?? textOf(member?.email);
}

/** An id from the config, a ref or an answer, checked before it enters a path or a query. */
export function idPart(id: string): string {
  if (!ID.test(id)) throw new Error('clickup id is not one');
  return encodeURIComponent(id);
}

/** The read model's scope of a source: `list:901`. */
export const scopeKey = (scope: ClickupScope): string => `${scope.kind}:${scope.id}`;

/** Every task of a scope, subtasks and closed ones included, page by page: the round's cursor reads the first page alone. No page when the scope has no task.
 * ponytail: no pacing. Some 9,000 tasks are a minute's 100 requests, and a 429 starts the read over; pace by x-ratelimit-remaining if a scope passes that. */
export async function listTasks(call: ClickupCall, team: string, scope: ClickupScope, query: TaskQuery): Promise<ClickupTask[][]> {
  const rest = new URLSearchParams({
    subtasks: 'true', include_closed: 'true', order_by: query.orderBy,
    ...(query.updatedSince === undefined ? {} : { date_updated_gt: String(query.updatedSince) }),
    ...(query.archived === true ? { archived: 'true' } : {}),
  });
  // the filter is written apart: the probes sent its brackets as they are, and URLSearchParams would encode them
  const path = `/v2/team/${idPart(team)}/task?${SCOPE_FILTER[scope.kind]}=${idPart(scope.id)}&${MARKDOWN}&${rest}`;
  const pages: ClickupTask[][] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = recordAt(await call(`${path}&page=${page}`), 'clickup tasks');
    const tasks = arrayAt(body.tasks, 'clickup tasks').map((t) => recordAt(t, 'clickup task'));
    if (tasks.length > 0 || page > 0) pages.push(tasks); // an empty later page counts: a task may have slid off it, onto one already read
    if (body.last_page === true || tasks.length === 0 || page + 1 === query.maxPages) return pages;
  }
  throw new WireError('clickup tasks page count');
}

/** One task by its internal id. An archived one is answered as it is. */
export async function readTask(call: ClickupCall, id: string): Promise<ClickupTask> {
  return recordAt(await call(`/v2/task/${idPart(id)}?${MARKDOWN}`), 'clickup task');
}

/** One task by its custom id. An unknown one answers 401 OAUTH_027, with a valid token (findings §7). */
export async function readTaskByCustomId(call: ClickupCall, team: string, customId: string): Promise<ClickupTask> {
  return recordAt(await call(`/v2/task/${idPart(customId)}?${MARKDOWN}&custom_task_ids=true&team_id=${idPart(team)}`), 'clickup task');
}

/** A task's own fields: status, priority, due date, assignees. Custom fields and tags have endpoints of their own. */
export async function putTask(call: ClickupCall, id: string, body: Record<string, unknown>): Promise<void> {
  await call(`/v2/task/${idPart(id)}`, { method: 'PUT', body: JSON.stringify(body) });
}

/** Moves a task to a status by its name, which ClickUp matches without regard to case. One its List lacks answers ITEM_114 (findings §3). */
export const putStatus = (call: ClickupCall, id: string, status: string): Promise<void> => putTask(call, id, { status });

/** What a custom field write sends (#1253): a date says whether it carries a time. */
export interface CustomFieldBody { value: unknown; value_options?: { time: boolean } }
const fieldPath = (taskId: string, fieldId: string): string => `/v2/task/${idPart(taskId)}/field/${idPart(fieldId)}`;

/** Each call is one of the Free plan's 60 custom field uses. */
export async function setCustomField(call: ClickupCall, taskId: string, fieldId: string, body: CustomFieldBody): Promise<void> {
  await call(fieldPath(taskId, fieldId), { method: 'POST', body: JSON.stringify(body) });
}

export async function clearCustomField(call: ClickupCall, taskId: string, fieldId: string): Promise<void> {
  await call(fieldPath(taskId, fieldId), { method: 'DELETE' });
}

/**
 * Whether ClickUp's API can add or remove a tag of this name. One with "/" answers 404 however it is encoded (probed 2026-12-20);
 * "." and ".." stay dot segments even encoded, so the URL would collapse onto the task itself (DELETE /v2/task/{id} deletes it).
 */
export const isTagWritable = (tag: string): boolean => !tag.includes('/') && tag !== '.' && tag !== '..';

function tagPath(taskId: string, tag: string): string {
  // the callers refuse such a name first: this keeps a missed one from ever reaching another endpoint
  if (!isTagWritable(tag)) throw new Error(`the tag "${tag}" cannot be changed through ClickUp's API`);
  return `/v2/task/${idPart(taskId)}/tag/${encodeURIComponent(tag)}`;
}

/** Adds a tag; one the Space lacks is created in it. */
export async function addTag(call: ClickupCall, taskId: string, tag: string): Promise<void> {
  await call(tagPath(taskId, tag), { method: 'POST' });
}

export async function removeTag(call: ClickupCall, taskId: string, tag: string): Promise<void> {
  await call(tagPath(taskId, tag), { method: 'DELETE' });
}

/** A new task as POST /list/{id}/task takes it. A status the List lacks answers CRTSK_001, a parent at the 7th level ITEM_224 (findings §3,
 * §5); a tag the Space lacks is created by ClickUp. */
export interface ClickupTaskBody { name: string; markdown_content?: string; tags: string[]; status: string; parent?: string }
/** The ids a create answers: the internal one keys everything, the custom one is what the Hive shows when the Space has them. */
export interface ClickupNewTask { id: string; customId: string | null }

/** Creates a task in a List, under `parent` when the body names one (the parent's own List: ClickUp puts a subtask there). */
export async function postTask(call: ClickupCall, listId: string, body: ClickupTaskBody): Promise<ClickupNewTask> {
  const sent = body.parent === undefined ? body : { ...body, parent: idPart(body.parent) };
  const made = recordAt(await call(`/v2/list/${idPart(listId)}/task`, { method: 'POST', body: JSON.stringify(sent) }), 'clickup task');
  return { id: textAt(made, 'id', 'clickup task'), customId: textOf(made.custom_id) ?? null };
}

/** The other end of a dependency written on a task: the one it waits on, or the one that waits on it (findings §4). */
export type DependencyEnd = { depends_on: string } | { dependency_of: string };

/** Adds a dependency. One that would close a circle answers DEPENDS_012. */
export async function postDependency(call: ClickupCall, id: string, end: DependencyEnd): Promise<void> {
  const body = Object.fromEntries(Object.entries(end).map(([key, other]: [string, string]) => [key, idPart(other)]));
  await call(`/v2/task/${idPart(id)}/dependency`, { method: 'POST', body: JSON.stringify(body) });
}

/** Removes the dependency by which `id` waits on `dependsOn`, the one form that was probed: to remove what a task blocks, call it on the other. */
export async function deleteDependency(call: ClickupCall, id: string, dependsOn: string): Promise<void> {
  await call(`/v2/task/${idPart(id)}/dependency?depends_on=${idPart(dependsOn)}`, { method: 'DELETE' });
}

/** Links two tasks (#1257). A link has no direction: it shows on both tasks' linked_tasks. */
export async function postLink(call: ClickupCall, id: string, other: string): Promise<void> {
  await call(`/v2/task/${idPart(id)}/link/${idPart(other)}`, { method: 'POST' });
}

/** Removes the link between two tasks (#1257). */
export async function deleteLink(call: ClickupCall, id: string, other: string): Promise<void> {
  await call(`/v2/task/${idPart(id)}/link/${idPart(other)}`, { method: 'DELETE' });
}

/** The token's own user, named as a task's assignees are, so `@me` finds them; the timezone dates without a time are kept in (#1253). */
export async function readUser(call: ClickupCall): Promise<{ id: string; name?: string; timezone?: string }> {
  const user = recordAt(recordAt(await call('/v2/user'), 'clickup user').user, 'clickup user');
  const id = typeof user.id === 'number' ? String(user.id) : textAt(user, 'id', 'clickup user');
  const name = memberName(user);
  const timezone = textOf(user.timezone);
  return { id, ...(name === undefined ? {} : { name }), ...(timezone === undefined ? {} : { timezone }) };
}

function commentOf(value: unknown): ClickupComment {
  const c = recordAt(value, 'clickup comment');
  const created = isoOfMs(c.date);
  if (created === undefined) throw new WireError('clickup comment date');
  return { id: textAt(c, 'id', 'clickup comment'), author: memberName(c.user) ?? null, created, body: commentToMarkdown(c.comment) };
}

/** Every comment of a task, oldest first. ClickUp answers 25 at a time, newest first, and takes the last one read as the next page's start. */
export async function readComments(call: ClickupCall, taskId: string): Promise<ClickupComment[]> {
  const path = `/v2/task/${idPart(taskId)}/comment`;
  let read: ClickupComment[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const last = read.at(-1);
    const start = last === undefined ? '' : `?start=${Date.parse(last.created)}&start_id=${idPart(last.id)}`;
    const body = recordAt(await call(`${path}${start}`), 'clickup comments');
    const seen = new Set(read.map((c) => c.id));
    const fresh = arrayAt(body.comments, 'clickup comments').map(commentOf).filter((c) => !seen.has(c.id));
    if (fresh.length === 0) return [...read].reverse();
    read = [...read, ...fresh];
  }
  throw new WireError('clickup comments page count');
}

const NOT_FOUND = 404;

/** A comment on a task (#1262), in Markdown; it notifies no one. Answers its id, a number in ClickUp's reference. */
export async function postComment(call: ClickupCall, taskId: string, body: string): Promise<string> {
  const made = recordAt(await call(`/v2/task/${idPart(taskId)}/comment`, { method: 'POST', body: JSON.stringify({ comment_markdown: body, notify_all: false }) }), 'clickup comment');
  return typeof made.id === 'number' ? String(made.id) : textAt(made, 'id', 'clickup comment');
}

/** Replaces a comment's text (#1262); false when ClickUp no longer has it. Its edit documents no Markdown, so the text shows as plain. The
 * reference marks `assignee` as required: it is left out, since sending one would assign the comment to somebody. */
export async function editComment(call: ClickupCall, commentId: string, body: string): Promise<boolean> {
  try {
    await call(`/v2/comment/${idPart(commentId)}`, { method: 'PUT', body: JSON.stringify({ comment_text: body, resolved: false }) });
    return true;
  } catch (err) {
    if (err instanceof ClickupHttpError && err.status === NOT_FOUND) return false;
    throw err;
  }
}
