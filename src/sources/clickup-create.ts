import type { SourceItem as StoredItem } from '../read-model/source-items.js';
import { CreateRefusedError, IssuePlacementError } from '../source-create.js';
import type { CreatedRef, Source } from '../types.js';
import { ClickupHttpError, isEcode } from './clickup-fetch.js';
import { taskUrl } from './clickup-listing.js';
import { type ClickupCall, type ClickupScope, type ClickupTask, postTask, readTask } from './clickup-queries.js';
import { isInScope, readListStatuses, readTags, scopeName } from './clickup-structure.js';

// A ClickUp source's create (#1259), out of clickup.ts so it stays small: the checks before any write, the POST, then the read back the
// adapter stores, as jira-create.ts is for Jira
type CreateFields = Parameters<NonNullable<Source['create']>>[0];
type CreateOptions = Awaited<ReturnType<NonNullable<Source['createOptions']>>>;

/** Findings §5: a task nests at most 7 levels below its root; the 8th answers ITEM_224. */
export const CLICKUP_MAX_DEPTH = 7;
const MAX_WALK = CLICKUP_MAX_DEPTH + 1; // the task and its 7 ancestors: a longer chain is a loop in stale rows, never a real tree
const HTTP_BAD_REQUEST = 400;
const NO_STATUS = 'CRTSK_001';
const TOO_DEEP = 'ITEM_224';
const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A task as the depth and scope checks read it: from its stored row, else read live (clickup.ts decides which). key is its shown id. */
export interface ClickupParent { id: string; key: string; parentId: string | null; listId: string | null; folderId: string | null; spaceId: string | null }

export interface ClickupCreateDeps {
  call: ClickupCall;
  createList: string; // where a task with no parent goes
  scope: ClickupScope;
  parentOf(id: string): Promise<ClickupParent>;
  place(read: ClickupTask): void; // stores the new task as it reads back, so the next listing has it before any round
}

const textIn = (data: StoredItem['data'], key: string): string | null => {
  const value = data[key];
  return typeof value === 'string' ? value : null;
};

/** A stored row as a parent: clickup-item.ts keeps where a task lives in its data. */
export function parentOfRow(row: StoredItem): ClickupParent {
  const { data } = row;
  return { id: row.nodeId, key: row.key, parentId: row.parentId, listId: textIn(data, 'listId'), folderId: textIn(data, 'folderId'), spaceId: textIn(data, 'spaceId') };
}

const tooDeep = (key: string): CreateRefusedError => new CreateRefusedError(`${key} is ${CLICKUP_MAX_DEPTH} levels deep: ClickUp nests nothing under it`);

// The task, then each ancestor up to its root
async function chainOf(parentOf: ClickupCreateDeps['parentOf'], id: string): Promise<ClickupParent[]> {
  const chain: ClickupParent[] = [];
  let next: string | null = id;
  while (next !== null) {
    if (chain.length === MAX_WALK) throw new CreateRefusedError(`${chain[0].key} has more than ${CLICKUP_MAX_DEPTH} levels above it: ClickUp nests nothing under it`);
    const found: ClickupParent = await parentOf(next);
    chain.push(found);
    next = found.parentId;
  }
  return chain;
}

const levelsLeft = (chain: readonly ClickupParent[]): number => CLICKUP_MAX_DEPTH - (chain.length - 1);

/** Source.createDepth (#1259): how many levels ClickUp still takes under the task; 0 at the 7th level. */
export async function clickupCreateDepth(parentOf: ClickupCreateDeps['parentOf'], id: string): Promise<number> {
  return levelsLeft(await chainOf(parentOf, id));
}

// A ClickUp task always has a status and has no issue types: both refused before any call
function statusOf(fields: CreateFields): string {
  if (fields.column === null) throw new CreateRefusedError('a ClickUp task always has a status');
  if (fields.issueType !== undefined) throw new CreateRefusedError('a ClickUp source has no issue types');
  return fields.column;
}

// The parent's List, once it is known to take one more level and to live in the scope: a task the source never lists would leave the
// user with no task in the Hive
async function parentList(deps: ClickupCreateDeps, id: string): Promise<{ listId: string; key: string }> {
  const chain = await chainOf(deps.parentOf, id);
  const { key, listId, folderId, spaceId } = chain[0];
  if (levelsLeft(chain) === 0) throw tooDeep(key);
  if (listId === null || !(await isInScope(deps.call, deps.scope, { listId, folderId, spaceId }))) {
    throw new CreateRefusedError(`${key} is in a List outside ${scopeName(deps.scope)}`);
  }
  return { listId, key };
}

// A 400 on the POST created nothing: a refusal, not a retry. ClickUp's own words are never kept (clickup-fetch.ts), so these are the Hive's
function refused(err: unknown, status: string, parentKey: string | undefined): never {
  if (isEcode(err, NO_STATUS)) throw new CreateRefusedError(`the ClickUp list has no status "${status}"`);
  if (isEcode(err, TOO_DEEP) && parentKey !== undefined) throw tooDeep(parentKey);
  if (err instanceof ClickupHttpError && err.status === HTTP_BAD_REQUEST) throw new CreateRefusedError('ClickUp refused the task');
  throw err;
}

/** A new task in createList, or in its parent's List under it (#1259), checked before any write. The POST sets the status itself, so there is
 * no placement step; a failure once the task exists is an IssuePlacementError carrying its ref, so no retry makes a second one. */
export async function createClickupTask(deps: ClickupCreateDeps, fields: CreateFields): Promise<{ itemId: string; ref: CreatedRef }> {
  const status = statusOf(fields);
  const under = fields.parent === undefined ? undefined : await parentList(deps, fields.parent);
  const body = fields.body ?? '';
  const made = await postTask(deps.call, under?.listId ?? deps.createList, {
    name: fields.title, tags: fields.labels, status,
    ...(body === '' ? {} : { markdown_content: body }), ...(fields.parent === undefined ? {} : { parent: fields.parent }),
  }).catch((err: unknown) => refused(err, status, under?.key));
  const ref: CreatedRef = { id: made.customId ?? `CU-${made.id}`, url: taskUrl(made.id) };
  try {
    deps.place(await readTask(deps.call, made.id));
  } catch (err) {
    throw new IssuePlacementError(`task ${ref.id} was created but could not be read back: ${errorMessage(err)}`, ref);
  }
  return { itemId: made.id, ref };
}

/** The create dialog's menus (#1259), read live once per opening: createList's statuses in ClickUp's order and the Space's tags. */
export async function readClickupCreateOptions(call: ClickupCall, createList: string, spaceId: string): Promise<CreateOptions> {
  const [statuses, labels] = await Promise.all([readListStatuses(call, createList), readTags(call, spaceId)]);
  return { statuses: statuses.map((s) => s.name), labels };
}
