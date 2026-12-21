// A decomposition written into its goal's own source (#832): a Jira or ClickUp goal's tree (#1260) as issues or subtasks of that source,
// through the source's calls only (createDepth, comment, create, relate), so every new item is re-read and stored by the adapter and reaches
// the read model with no sync. The GitHub write (decomposition-write.ts) keeps its GraphQL. Each item is recorded through `record` as soon as
// the source made it, so a retry creates none twice; the blockers are replayed, and a link the source already holds is done (relate reads
// before it writes).
import { DESIGN_KEY, type Recorded, designComment, designLink, issueBody } from './decomposition.js';
import { parentOf } from './decomposition-check.js';
import type { Refusal } from './server-tasks.js';
import { CreateRefusedError } from './source-create.js';
import type { Decomposition, DecompositionNode, Source, SourceConfig } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_BAD_GATEWAY = 502;

/** The source calls the write goes through (#832); item only reads the key of an issue an earlier press made. */
export type WriteSource = Required<Pick<Source, 'create' | 'relate' | 'comment' | 'createDepth'>> & Pick<Source, 'item'>;
export const isWritable = (source: Source | undefined): source is Source & WriteSource =>
  source?.create !== undefined && source.relate !== undefined && source.comment !== undefined && source.createDepth !== undefined;

/** The source types whose goal takes its tree in its own source (#832, #1260): the one rule readGoal and awaitsCreation share. */
export type OwnSourceType = 'jira' | 'clickup';
export const writesOwnSource = (entry: Pick<SourceConfig, 'type'> | undefined): entry is Pick<SourceConfig, 'type'> & { type: OwnSourceType } =>
  entry?.type === 'jira' || entry?.type === 'clickup';
/** Whether the file's Blocked by lines can be written (#832): Jira through its first blocking link type; ClickUp always, since only its
 * dependencies block (#1260). */
export const blocksOf = (entry: SourceConfig | undefined): boolean =>
  entry?.type === 'clickup' || (entry?.type === 'jira' && entry.blockingLinkTypes.length > 0);
/** What a step records (#1260): the adapter's own id after the source's name, as text, since ClickUp's has letters. */
export const ownIdOf = (itemId: string): string => itemId.slice(itemId.indexOf(':') + 1);
/** The text Item.id starts with under qualifyId (#180): stripped back off a shown id, since no ref grammar takes a qualified key (#1260). */
export const qualifierOf = (entry: Pick<SourceConfig, 'name' | 'qualifyId' | 'prefix'> | undefined): string | undefined =>
  entry?.qualifyId === true ? `${entry.prefix ?? entry.name}-` : undefined;
export const unqualified = (shown: string, qualifier: string | undefined): string =>
  qualifier !== undefined && shown.startsWith(qualifier) ? shown.slice(qualifier.length) : shown;

/** The goal (#832): its namespaced itemId (`tickets:10001`) and the shown id its items name as their parent (`ABC-1`, `CU-86a1`, #1260). */
export interface SourceGoal { itemId: string; key: string }
export interface SourceWriteTarget { goal: SourceGoal; column: string; address?: string; qualifier?: string } // address: fileAddress; absent, no Design: link (#741). qualifier: qualifierOf's, stripped off an id read back (#1260)
export interface SourceWriteDeps { source: WriteSource; record(id: string, value: string): Promise<void> }
/** The goal's own id once every step is done, else what was done and the source's words: 400 for a refusal, 502 otherwise. */
export type SourceOutcome = { root: string } | { error: string; status: number };

export const NO_BLOCKING_TYPE_MESSAGE = 'the source has no blocking link type: the file\'s "Blocked by" lines cannot be written';
export const tooDeepMessage = (node: string, key: string, depth: number): string =>
  `node ${node} is too deep for ${key}: it takes ${depth} level${depth === 1 ? '' : 's'} of issues under it`;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const levelOf = (id: string): number => id.split('.').length; // "1" is the first level under the goal, "1.2" the second
const prefixOf = (itemId: string): string => itemId.slice(0, itemId.indexOf(':') + 1);

/** The checks before anything is written (#832): blockers on a source with no blocking type, a goal above the epic (createDepth's refusal),
 * and the first node deeper than the goal takes. Each is a 409, so a file is never half-written over a setting or a level. */
export async function sourceRefusal(source: Pick<WriteSource, 'createDepth'>, d: Decomposition, goal: SourceGoal, hasBlockingType: boolean): Promise<Refusal | undefined> {
  if (!hasBlockingType && d.nodes.some((n) => n.blockedBy.length > 0)) return { status: HTTP_CONFLICT, message: NO_BLOCKING_TYPE_MESSAGE };
  const depth = await source.createDepth(goal.itemId).catch((err: unknown) => {
    if (err instanceof CreateRefusedError) return err;
    throw err;
  });
  if (depth instanceof CreateRefusedError) return { status: HTTP_CONFLICT, message: depth.message };
  const deep = d.nodes.find((n) => levelOf(n.id) > depth);
  return deep === undefined ? undefined : { status: HTTP_CONFLICT, message: tooDeepMessage(deep.id, goal.key, depth) };
}

interface Ctx extends SourceWriteDeps {
  d: Decomposition; target: SourceWriteTarget; recorded: Recorded;
  ids: Map<string, string>; keys: Map<string, string>; // node id → itemId; itemId → shown id
}

function idOf(ctx: Ctx, nodeId: string): string {
  if (nodeId === '') return ctx.target.goal.itemId;
  const id = ctx.ids.get(nodeId);
  if (id === undefined) throw new Error(`no issue for node ${nodeId}`); // the parser refuses a node before its parent or blocker
  return id;
}

// The shown id a body or a blocker names (#1260: ClickUp's ref grammar takes CU-<id> or a custom id, never the bare id its URL ends in): known for the goal and for what this press made; read once from the source for what an earlier press made
async function keyOf(ctx: Ctx, itemId: string): Promise<string> {
  const known = ctx.keys.get(itemId);
  if (known !== undefined) return known;
  const read = await ctx.source.item(itemId, '');
  const shown = 'entry' in read ? read.entry.item.id : 'item' in read ? read.item.id : undefined;
  if (shown === undefined) throw new Error(`${itemId} is gone from the source`);
  const key = unqualified(shown, ctx.target.qualifier);
  ctx.keys.set(itemId, key);
  return key;
}

// The goal's design, posted once as a comment and never edited into its description, as on GitHub
async function postDesign(ctx: Ctx): Promise<void> {
  const { d, target, recorded } = ctx;
  if (d.design === undefined || recorded[DESIGN_KEY] !== undefined) return;
  await ctx.source.comment(target.goal.itemId, designComment(d));
  await ctx.record(DESIGN_KEY, ownIdOf(target.goal.itemId));
}

// One node's issue under its parent's, typed by the adapter from the parent's level (no issueType is sent). ponytail: a crash between the
// source's answer and the record leaves one duplicate, as on GitHub
async function ensure(ctx: Ctx, node: DecompositionNode): Promise<void> {
  const recorded = ctx.recorded[node.id];
  if (recorded !== undefined) {
    ctx.ids.set(node.id, `${prefixOf(ctx.target.goal.itemId)}${recorded}`);
    return;
  }
  const parent = idOf(ctx, parentOf(node.id));
  const { address, column } = ctx.target;
  const links = { parent: await keyOf(ctx, parent), ...(address === undefined ? {} : { design: designLink(ctx.d, node, address) }) };
  const labels = ctx.d.label === undefined ? [] : [ctx.d.label];
  const made = await ctx.source.create({ title: node.title, body: issueBody(node, links), column, labels, parent });
  if (made.itemId === undefined) throw new Error(`the source answered no item for "${node.title}"`);
  await ctx.record(node.id, ownIdOf(made.itemId));
  ctx.ids.set(node.id, made.itemId);
  ctx.keys.set(made.itemId, made.ref.id);
}

// One add per Blocked by, in file order, after every issue exists: relate takes the source's first blocking type and its direction
async function relateAll(ctx: Ctx): Promise<void> {
  for (const node of ctx.d.nodes) {
    for (const blocker of node.blockedBy) {
      await ctx.source.relate(idOf(ctx, node.id), { action: 'add', kind: 'blockedBy', ref: await keyOf(ctx, idOf(ctx, blocker)) });
    }
  }
}

/** The write (#832), skipping the keys `recorded` holds: the design comment, every node's issue in file order, then the blockers. Run after
 * sourceRefusal. What was done stays recorded, so a second press resumes. */
export async function writeSourceDecomposition(deps: SourceWriteDeps, d: Decomposition, target: SourceWriteTarget, recorded: Recorded): Promise<SourceOutcome> {
  const ctx: Ctx = { ...deps, d, target, recorded, ids: new Map(), keys: new Map([[target.goal.itemId, target.goal.key]]) };
  try {
    await postDesign(ctx);
    for (const node of d.nodes) await ensure(ctx, node);
    await relateAll(ctx);
    return { root: ownIdOf(target.goal.itemId) };
  } catch (err) {
    const status = err instanceof CreateRefusedError ? HTTP_BAD_REQUEST : HTTP_BAD_GATEWAY;
    return { error: `created ${ctx.ids.size} of ${d.nodes.length} issues; ${messageOf(err)}`, status };
  }
}
