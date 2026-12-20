import { ItemNotOnSourceError } from '../field-values.js';
import type { ItemStore } from '../read-model/items.js';
import type { CloseAction, CloseReason, Gql, Item, ItemAction, SourceItemRead, SourceItem } from '../types.js';
import { readItem } from './github-fields.js';
import { CLOSE_ISSUE, DELETE_ISSUE, ISSUE_BY_NUMBER, ISSUE_ID, issueRef, issueRepo, type GhItemFieldsNode, type IssueByNumberData, type IssueIdData, type IssueRef } from './github-queries.js';
import { statusOf } from './github-tree.js';

/** What one item's read needs of the adapter (#567): its transport and project, the poll's steps on one node, unfiltered and in any Status
 * option, the source's own filtering judged apart, and the read model when there is one. */
export interface ItemReadContext {
  gql: Gql; projectId: string;
  entry(node: GhItemFieldsNode): Promise<SourceItem | undefined>; // undefined only for a node with no Status value
  isListed(node: GhItemFieldsNode, entry: SourceItem): boolean;
  store?: ItemStore;
}

const GONE: SourceItemRead = { reason: 'gone' };
type IssueFields = Pick<Item, 'id' | 'title' | 'body' | 'url' | 'createdAt'>;
const createdAt = (at: string | undefined): Pick<Item, 'createdAt'> => (typeof at === 'string' ? { createdAt: at } : {});

// The caller matches the answer to its task by itemId; the issue alone carries no tree, facets, blockers or task props. A column only for a
// closed item still on the Project
const issueRead = (itemId: string, isClosed: boolean, fields: IssueFields, column?: string): SourceItemRead =>
  (isClosed ? { reason: 'closed', item: { itemId, ...fields }, ...(column === undefined ? {} : { column }) } : { reason: 'project', item: { itemId, ...fields } });

// Off the Project is a null node or another project's: readItem refuses both alike
async function projectNode(ctx: ItemReadContext, itemId: string): Promise<GhItemFieldsNode | undefined> {
  try {
    return await readItem(ctx.gql, itemId, ctx.projectId);
  } catch (err) {
    if (err instanceof ItemNotOnSourceError) return undefined;
    throw err;
  }
}

// The refetch stores the issue as an issue page's does, and its row answers; the cooldown's row is fresh enough for a poll. failed rejects,
// so 1.5 leaves the task as it was, as after a failed poll. Only the refetch's own gone ends the item: a skipped refetch (cooldown, backoff,
// a stopped loop) over an issue the model never held reads the wire, so a transient state never answers gone
async function modelIssue(ctx: ItemReadContext, store: ItemStore, rows: string, itemId: string, url: string, ref: IssueRef): Promise<SourceItemRead> {
  const repository = `${ref.owner}/${ref.name}`;
  const outcome = await store.refetch(repository, ref.number);
  if (outcome === 'failed') throw new Error(`issue ${repository}#${ref.number} could not be read`);
  if (outcome === 'gone') return GONE;
  const row = store.db.issue(rows, repository, ref.number);
  if (row === undefined) return wireIssue(ctx.gql, itemId, ref);
  return issueRead(itemId, row.state === 'closed', { id: String(row.number), title: row.title, body: row.body, url, createdAt: row.createdAt });
}

// No read model (headless, most tests) or no login to read it under: one call, as the refetch costs
async function wireIssue(gql: Gql, itemId: string, ref: IssueRef): Promise<SourceItemRead> {
  const issue = ((await gql(ISSUE_BY_NUMBER, { owner: ref.owner, name: ref.name, number: ref.number })) as IssueByNumberData).repository?.issue;
  if (!issue) return GONE;
  return issueRead(itemId, issue.state === 'CLOSED', { id: String(issue.number), title: issue.title, body: issue.body ?? '', url: issue.url, ...createdAt(issue.createdAt) });
}

// Past the Project the item id names nothing: the task's url is what still reaches the issue
async function offProject(ctx: ItemReadContext, itemId: string, url: string): Promise<SourceItemRead> {
  const ref = issueRef(url);
  if (ref === undefined) return GONE;
  const rows = await ctx.store?.source();
  return ctx.store !== undefined && rows !== undefined ? modelIssue(ctx, ctx.store, rows, itemId, url, ref) : wireIssue(ctx.gql, itemId, ref);
}

/** #567: one item read past the listing, never a listing. On the Project: closed first, whatever the filter says, else the poll's entry and
 * whether the source's own filtering keeps it. Off it: the issue alone. Rejects when a read fails. */
export async function readOneItem(ctx: ItemReadContext, itemId: string, url: string): Promise<SourceItemRead> {
  const node = await projectNode(ctx, itemId);
  if (node === undefined) return offProject(ctx, itemId, url);
  const c = node.content;
  if (c?.__typename !== 'Issue' || typeof c.number !== 'number' || !c.url) return GONE;
  const fields = { id: String(c.number), title: c.title ?? `#${c.number}`, body: c.body ?? '', url: c.url, ...createdAt(c.createdAt) };
  if (c.state === 'CLOSED') return issueRead(itemId, true, fields, statusOf(node));
  const entry = await ctx.entry(node);
  if (entry === undefined) return issueRead(itemId, false, fields); // no Status value: no column to answer
  return { reason: ctx.isListed(node, entry) ? 'listing' : 'filter', entry };
}

const STATE_REASONS: Record<CloseReason, string> = { wontDo: 'NOT_PLANNED', duplicate: 'DUPLICATE' }; // #314

// A close's variables (#314): the reason as GitHub's state reason; a duplicate's original is named by number in the issue's own repository
// and resolved to its node id first. A bare close sends the issue alone, as before.
export async function closeVariables(gql: Gql, issueId: string, url: string | undefined, { reason, duplicateOf }: CloseAction): Promise<Record<string, string>> {
  const stated: Record<string, string> = reason === undefined ? { issueId } : { issueId, stateReason: STATE_REASONS[reason] };
  if (duplicateOf === undefined) return stated;
  const repo = issueRepo(url ?? '');
  if (!repo) throw new Error(`"duplicateOf" needs the issue's repository: ${url ?? 'no url'} is no issue url`);
  const original = ((await gql(ISSUE_ID, { ...repo, number: duplicateOf })) as IssueIdData).repository?.issue?.id;
  if (!original) throw new Error(`issue #${duplicateOf} not found in ${repo.owner}/${repo.name}`);
  return { ...stated, duplicateIssueId: original };
}

/** #1282: a Project workflow can close the issue before the Hive's own close lands, and GitHub then refuses it. The issue is read live, never
 * from the read model, which may be stale: closed already counts as done (with the reason it was closed with); any other outcome, a failed
 * read included, rethrows the refusal. A bad duplicate original still fails first, outside the catch. */
export async function closeIssue(gql: Gql, issueId: string, url: string | undefined, action: CloseAction): Promise<void> {
  const variables = await closeVariables(gql, issueId, url, action);
  try {
    await gql(CLOSE_ISSUE, variables);
  } catch (err) {
    const ref = issueRef(url ?? '');
    const state = ref && await gql(ISSUE_BY_NUMBER, { owner: ref.owner, name: ref.name, number: ref.number }).then((data) => (data as IssueByNumberData).repository?.issue?.state, () => undefined);
    if (state !== 'CLOSED') throw err;
  }
}

/** #568: an action on an item the last listing does not hold, a task a project read found off the Project. archive and remove are already
 * done (the item is off the Project); close and delete reach the issue by its url, one lookup. Rejects when the url names no issue. */
export async function applyOffProject(gql: Gql, action: ItemAction, url: string): Promise<void> {
  if (action.type === 'archive' || action.type === 'remove') return;
  const ref = issueRef(url);
  const issueId = ref && ((await gql(ISSUE_ID, { owner: ref.owner, name: ref.name, number: ref.number })) as IssueIdData).repository?.issue?.id;
  if (!issueId) throw new Error(`"${action.type}" off the Project found no issue: ${url === '' ? 'no url' : url}`);
  await (action.type === 'close' ? closeIssue(gql, issueId, url, action) : gql(DELETE_ISSUE, { issueId }));
}
