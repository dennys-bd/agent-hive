import { isNetworkError } from '../fork.js';
import type { Logger } from '../log.js';
import { isNotConnected, isRateLimited } from '../source-errors.js';
import type { Gql, MemberReason, SourceItem, SourceTree, TreeMember } from '../types.js';
import { MEMBERS_BATCH, membersQuery, type GhItemNode, type GhMemberIssue, type MembersData } from './github-queries.js';
import { membersOf, statusOf, treeLinks } from './github-tree.js';

// #1213: the members of a Project's trees the listing lacks. An archived item leaves the listing, so its issue is read by its node id, from
// the parent and sub-issue ids of what is listed

export const MAX_MEMBER_ROUNDS = 8;
export const MAX_MEMBER_IDS = 300; // three calls of 100: a Project with more keeps the first ones

/** A read issue as a listing's node, so treeLinks links both alike: its item's id and Status on the Project, its own id off it. */
export interface ReadMember { node: GhItemNode; isArchived: boolean; isOnProject: boolean }

const isIssue = (node: Partial<GhMemberIssue> | null): node is GhMemberIssue => typeof node?.id === 'string' && typeof node.number === 'number';

function readMember(issue: GhMemberIssue, projectId: string): ReadMember {
  const item = (issue.projectItems?.nodes ?? []).find((i) => i.project?.id === projectId);
  const { projectItems: _items, parent: _parent, ...fields } = issue;
  return {
    node: { id: item?.id ?? issue.id, fieldValueByName: item?.fieldValueByName ?? null, content: { __typename: 'Issue', ...fields } },
    isArchived: item?.isArchived ?? false, isOnProject: item !== undefined,
  };
}

type Near = { parent?: { id?: string } | null; subIssues?: GhMemberIssue['subIssues'] } | null | undefined;
const nearIds = (issue: Near): string[] => [issue?.parent?.id, ...(issue?.subIssues?.nodes ?? []).map((s) => s.id)].filter((id) => id !== undefined);

// One call of a wide failure (no network, no login, a rate limit) is every call's: splitting it would only send more of them
const isWide = (err: unknown): boolean => isNetworkError(err) || isNotConnected(err) || isRateLimited(err) || /rate limit/i.test(String(err));

// GitHub refuses the whole call for one unreadable id: a refused call is split until that id is alone, and only it is lost. `errors` gathers
// the lost ones' reasons
async function readIds(gql: Gql, ids: readonly string[], errors: unknown[]): Promise<GhMemberIssue[]> {
  try {
    return (((await gql(membersQuery(ids))) as MembersData).nodes ?? []).filter(isIssue);
  } catch (err) {
    if (isWide(err)) throw err;
    if (ids.length === 1) {
      errors.push(err);
      return [];
    }
    const half = Math.ceil(ids.length / 2);
    return [...(await readIds(gql, ids.slice(0, half), errors)), ...(await readIds(gql, ids.slice(half), errors))];
  }
}

async function readRound(gql: Gql, ids: readonly string[]): Promise<GhMemberIssue[]> {
  const errors: unknown[] = [];
  const read: GhMemberIssue[] = [];
  for (let at = 0; at < ids.length; at += MEMBERS_BATCH) read.push(...(await readIds(gql, ids.slice(at, at + MEMBERS_BATCH), errors)));
  if (errors.length === ids.length) throw errors[0]; // every one refused: a failed read, never "no members"
  return read;
}

/** The issues of the listing's trees that the listing lacks, round by round: the parents and sub-issues the listing names, then those of what
 * came back. From an issue off the Project only issues on it are kept, so an unrelated umbrella issue does not bring its whole tree. Rejects
 * when a round reads nothing at all. */
export async function readMembers(gql: Gql, listing: readonly GhItemNode[], projectId: string, log?: Pick<Logger, 'warn'>): Promise<ReadMember[]> {
  const seen = new Set(listing.flatMap((n) => n.content?.id ?? []));
  const found: ReadMember[] = [];
  let asked = 0;
  // each wanted id, and whether an issue on the Project names it
  const wantedOf = (from: { issue: Near; isOnProject: boolean }[]): Map<string, boolean> => {
    const wanted = new Map<string, boolean>();
    for (const { issue, isOnProject } of from) for (const id of nearIds(issue)) if (!seen.has(id)) wanted.set(id, isOnProject || wanted.get(id) === true);
    return wanted;
  };
  let wanted = wantedOf(listing.map((n) => ({ issue: n.content, isOnProject: true })));
  for (let round = 0; wanted.size > 0; round++) {
    const ids = [...wanted.keys()].slice(0, MAX_MEMBER_IDS - asked);
    if (round === MAX_MEMBER_ROUNDS || ids.length < wanted.size) log?.warn(`tree members: more than ${MAX_MEMBER_ROUNDS} levels or ${MAX_MEMBER_IDS} issues off the listing; the ones past them are not shown`);
    if (round === MAX_MEMBER_ROUNDS || ids.length === 0) break;
    asked += ids.length;
    const read = (await readRound(gql, ids)).map((issue) => ({ issue, ...readMember(issue, projectId) }));
    const kept = read.filter(({ issue, isOnProject }) => isOnProject || wanted.get(issue.id) === true);
    for (const { issue } of kept) seen.add(issue.id);
    found.push(...kept.map(({ issue: _issue, ...member }) => member));
    wanted = wantedOf(kept);
  }
  return found;
}

/** The source's tree (#1213) over the listing and the read issues, a listed node winning over a read one. `kept` holds the listed tasks' item
 * ids, `judge` says why a listed node is none of them, and `isEpic` whether the source stamps it an epic. A draft or a pull request is never a member. */
export function sourceTree(listing: readonly GhItemNode[], read: readonly ReadMember[], kept: ReadonlySet<string>, judge: (node: GhItemNode) => MemberReason, isEpic: (node: GhItemNode) => boolean): SourceTree {
  const listed = new Set(listing.flatMap((n) => n.content?.id ?? []));
  const missing = read.filter(({ node }) => !listed.has(node.content?.id ?? ''));
  const nodes = [...listing, ...missing.map((m) => m.node)];
  const reasons = new Map(missing.map((m): [string, MemberReason] => [m.node.id, m.isArchived || !m.isOnProject ? 'project' : 'listing']));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const memberOf = (id: string): TreeMember | undefined => {
    const node = byId.get(id);
    const c = node?.content;
    if (node === undefined || c?.__typename !== 'Issue' || typeof c.number !== 'number' || !c.url) return undefined;
    const status = statusOf(node);
    return {
      itemId: id, id: String(c.number), title: c.title ?? `#${c.number}`, url: c.url, closed: c.state === 'CLOSED', reason: reasons.get(id) ?? judge(node),
      ...(status === undefined ? {} : { status }), ...(isEpic(node) ? { epic: true as const } : {}),
    };
  };
  return membersOf(treeLinks(nodes), kept, memberOf);
}

/** What the adapter hands its tree (#1213): whether `epics: hide` leaves nothing to show, and the two judgements of sourceTree. */
export interface TreeMembersDeps {
  gql: Gql;
  isHiding: boolean;
  judge(node: GhItemNode): MemberReason;
  isEpic(node: GhItemNode): boolean;
  log?: Pick<Logger, 'warn'>;
}

/** The adapter's members (#1213): `refresh` reads them again, after a full read alone, `settle` builds the tree of a poll's final list, `tree`
 * answers it. Kept out of the listing's nodes: an open archived child there would hold its epic, and `apply` would take it for a listed item. */
export interface TreeMembers {
  refresh(listing: readonly GhItemNode[], projectId: string): Promise<void>;
  settle(listing: readonly GhItemNode[], tasks: SourceItem[]): SourceItem[];
  tree(): SourceTree | undefined;
}

export function createTreeMembers({ gql, isHiding, judge, isEpic, log }: TreeMembersDeps): TreeMembers {
  let read: ReadMember[] | undefined;
  let tree: SourceTree | undefined = isHiding ? { members: [], children: {} } : undefined;
  return {
    refresh: async (listing, projectId) => {
      if (isHiding || (listing.length === 0 && read !== undefined)) return; // #568: an empty full read may be refused, so it replaces nothing
      try {
        read = await readMembers(gql, listing, projectId, log);
      } catch (err) { // display data: the poll goes on with the last ones
        log?.warn(`tree members not read: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    settle: (listing, tasks) => {
      if (!isHiding && read !== undefined) tree = sourceTree(listing, read, new Set(tasks.map((t) => t.item.itemId)), judge, isEpic);
      return tasks;
    },
    tree: () => tree,
  };
}
