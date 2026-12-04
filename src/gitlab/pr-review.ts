// A merge request's review on GitLab (#1060): a draft's anchor as GitLab's diff position, a line comment as a diff discussion, and (below) the
// popover's send as draft notes published together. Every refusal that can come before a write does. Every call goes through the host
// account's GitlabApi; one that got no answer is GitlabUnreachable.
import { createHash } from 'node:crypto';
import { type ParsedFile, parseDiff } from '../diff.js';
import { isObject } from '../pr-checks.js';
import type { DiffLine, LineAnchor, PrDraft, PrReviewEventInput } from '../types.js';
import { type GitlabApi, GitlabHttpError } from './api.js';
import { diffOfVersion, mrRoute, reached } from './changes.js';
import type { MrGuard } from './pr-writes.js';

const HUNK_START = /^@@ -(\d+)(?:,\d+)? \+(\d+)/;
const HTTP_CONFLICT = 409; // GitLab's answer to an approval whose sha is no longer the MR's head

/** Why a review or a line comment is refused before anything is written: a head that moved (or a line its diff no longer has), one's own MR,
 * or the account's pending drafts on GitLab, which bulk_publish would publish with the review. */
export type MrRefusalReason = 'stale' | 'own' | 'pending';

export class MrReviewRefused extends Error {
  readonly reason: MrRefusalReason;
  constructor(reason: MrRefusalReason) {
    super(`merge request review refused: ${reason}`);
    this.name = 'MrReviewRefused';
    this.reason = reason;
  }
}

/** The newest diff version: its id and the three commits GitLab places a diff note by. */
export interface MrDiffRefs { id: number; base: string; start: string; head: string }

/** One end of a range as GitLab takes it: its line code, its type (`null` for a context line) and its numbers on each side it exists on. */
export interface MrRangeEnd { line_code: string; type: 'new' | 'old' | null; old_line: number | null; new_line: number | null }

/** A diff note's position as GitLab takes it. */
export interface MrPosition {
  base_sha: string; start_sha: string; head_sha: string; position_type: 'text'; old_path: string; new_path: string;
  old_line?: number; new_line?: number; line_range?: { start: MrRangeEnd; end: MrRangeEnd };
}

const TYPE: Record<DiffLine['kind'], MrRangeEnd['type']> = { add: 'new', del: 'old', context: null };
const stale = (): never => {
  throw new MrReviewRefused('stale');
};

// Every line of the file as GitLab numbers it (Gitlab::Diff::Parser): each carries both running counters, so an added line's code keeps the old
// side's next number. The code hashes the new path, as Gitlab::Diff::File#file_path does
function codedLines(file: ParsedFile): MrRangeEnd[] {
  const pathSha = createHash('sha1').update(file.path).digest('hex');
  return file.hunks.flatMap((hunk) => {
    const [, from, to] = HUNK_START.exec(hunk.header) ?? [];
    let old = Number(from);
    let now = Number(to);
    return hunk.lines.map((line): MrRangeEnd => {
      const type = TYPE[line.kind];
      const end = { line_code: `${pathSha}_${old}_${now}`, type, old_line: type === 'new' ? null : old, new_line: type === 'old' ? null : now };
      if (type !== 'new') old += 1;
      if (type !== 'old') now += 1;
      return end;
    });
  });
}

const onSide = (lines: MrRangeEnd[], side: LineAnchor['side'], n: number): MrRangeEnd | undefined =>
  lines.find((line) => (side === 'new' ? line.new_line === n : line.old_line === n));

/** The anchor's position on the newest version (#1060): the end line on its side, both sides for a context line, and a range's line_range;
 * undefined when the version's diff has not its path or its lines. */
export function mrPosition(refs: MrDiffRefs, files: ParsedFile[], anchor: LineAnchor): MrPosition | undefined {
  const file = files.find((f) => f.path === anchor.path);
  if (file === undefined) return undefined;
  const lines = codedLines(file);
  const start = onSide(lines, anchor.side, anchor.start);
  const end = onSide(lines, anchor.side, anchor.end);
  if (start === undefined || end === undefined) return undefined;
  return {
    base_sha: refs.base, start_sha: refs.start, head_sha: refs.head, position_type: 'text', old_path: file.oldPath ?? file.path, new_path: file.path,
    ...(end.old_line === null ? {} : { old_line: end.old_line }),
    ...(end.new_line === null ? {} : { new_line: end.new_line }),
    ...(anchor.start < anchor.end ? { line_range: { start, end } } : {}),
  };
}

function sha(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`gitlab api: ${name} is not a text`);
  return value;
}

// GitLab lists the versions newest first; their entries carry the commits, so a review with no draft never reads a diff
async function newestRefs(api: Pick<GitlabApi, 'get'>, route: string): Promise<MrDiffRefs> {
  const { body } = await reached(api.get(`${route}/versions`));
  const newest: Record<string, unknown> = Array.isArray(body) && isObject(body[0]) ? body[0] : {};
  if (typeof newest.id !== 'number' || !Number.isSafeInteger(newest.id)) throw new Error('gitlab api: the merge request has no diff version');
  return { id: newest.id, base: sha(newest.base_commit_sha, 'base_commit_sha'), start: sha(newest.start_commit_sha, 'start_commit_sha'), head: sha(newest.head_commit_sha, 'head_commit_sha') };
}

// The newest version, which must be at the head the page showed and the guard read: else the page wrote on code it did not show
async function stillAt(api: Pick<GitlabApi, 'get'>, route: string, guard: MrGuard, head: string): Promise<MrDiffRefs> {
  const refs = await newestRefs(api, route);
  if (head !== guard.sha || head !== refs.head) stale();
  return refs;
}

// Every anchor placed on that version's diff, read once; one it no longer has is a stale page
async function positionsOf(api: Pick<GitlabApi, 'get'>, route: string, refs: MrDiffRefs, anchors: LineAnchor[]): Promise<MrPosition[]> {
  if (anchors.length === 0) return [];
  const files = parseDiff(diffOfVersion((await reached(api.get(`${route}/versions/${refs.id}?unidiff=true`))).body).diff);
  return anchors.map((anchor) => mrPosition(refs, files, anchor) ?? stale());
}

/** POST …/comment on a GitLab MR (#1060): one line comment as a diff discussion, published at once, as GitHub's one-comment review. */
export async function postLineComment(api: Pick<GitlabApi, 'get' | 'post'>, path: string, iid: number, guard: MrGuard, head: string, anchor: LineAnchor, text: string): Promise<void> {
  const route = mrRoute(path, iid);
  const refs = await stillAt(api, route, guard, head);
  const [position] = await positionsOf(api, route, refs, [anchor]);
  await reached(api.post(`${route}/discussions`, { body: text, position }));
}

/** What the review popover sends (#758). */
export interface MrReviewAsk { head: string; event: PrReviewEventInput; body: string }

/** What a send left on GitLab so far, for its rollback. */
interface Sent { notes: number[]; approved: boolean }

const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : 'error');

async function accountName(api: Pick<GitlabApi, 'get'>): Promise<string> {
  const { body } = await reached(api.get('user'));
  const name = isObject(body) ? body.username : undefined;
  if (typeof name !== 'string' || name === '') throw new Error('gitlab api: the user answer has no username');
  return name;
}

// bulk_publish publishes every pending draft of the account on the MR: one it did not write here would leave unseen
async function hasPendingDrafts(api: Pick<GitlabApi, 'get'>, route: string): Promise<boolean> {
  const { body } = await reached(api.get(`${route}/draft_notes`));
  if (!Array.isArray(body)) throw new Error('gitlab api: the draft notes answer is no list');
  return body.length > 0;
}

// One draft note; GitLab's refusal names the draft it refused, so the page can tell which
async function createDraft(api: Pick<GitlabApi, 'post'>, route: string, draft: PrDraft, position: MrPosition): Promise<number> {
  let body: unknown;
  try {
    ({ body } = await reached(api.post(`${route}/draft_notes`, { note: draft.text, position })));
  } catch (err) {
    throw err instanceof GitlabHttpError ? new Error(`${err.message} (rascunho em ${draft.anchor.path}:${draft.anchor.end})`) : err;
  }
  const id = isObject(body) ? body.id : undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error('gitlab api: a draft note answer with no id');
  return id;
}

// The approval at the head the page showed: a push since is GitLab's 409, the page's stale head
async function approve(api: Pick<GitlabApi, 'post'>, route: string, head: string): Promise<void> {
  try {
    await reached(api.post(`${route}/approve`, { sha: head }));
  } catch (err) {
    throw err instanceof GitlabHttpError && err.status === HTTP_CONFLICT ? new MrReviewRefused('stale') : err;
  }
}

async function publish(api: Pick<GitlabApi, 'post'>, route: string, ask: MrReviewAsk): Promise<void> {
  const state = ask.event === 'request_changes' ? { reviewer_state: 'requested_changes' } : {};
  await reached(api.post(`${route}/draft_notes/bulk_publish`, { ...(ask.body === '' ? {} : { note: ask.body }), ...state }));
}

// Nothing half-published: the draft notes this send created go, and its approval is withdrawn. Best effort, each failure logged
async function rollBack(api: Pick<GitlabApi, 'post' | 'delete'>, route: string, sent: Sent, warn: (line: string) => void): Promise<void> {
  for (const id of sent.notes) {
    await reached(api.delete(`${route}/draft_notes/${id}`)).catch((err: unknown) => warn(`could not delete draft note ${id}: ${wordsOf(err)}`));
  }
  if (sent.approved) await reached(api.post(`${route}/unapprove`, undefined)).catch((err: unknown) => warn(`could not withdraw the approval: ${wordsOf(err)}`));
}

// GitLab sets `reviewed` with no error when the account cannot request changes: said, not hidden. The review is published by now, so a list
// that cannot be read is logged, not the answer
async function changesRequested(api: Pick<GitlabApi, 'get'>, route: string, account: string, warn: (line: string) => void): Promise<boolean> {
  try {
    const { body } = await reached(api.get(`${route}/reviewers`));
    if (!Array.isArray(body)) {
      warn('the review was published but its reviewers answer is not a list');
      return true;
    }
    return body.some((r) => isObject(r) && isObject(r.user) && r.user.username === account && r.state === 'requested_changes');
  } catch (err) {
    warn(`the review was published but its reviewers could not be read: ${wordsOf(err)}`);
    return true;
  }
}

// The writes, in the drafts' order: every draft note, the approval, then one bulk_publish (none for an approval alone); a failure rolls back
async function writeReview(api: GitlabApi, route: string, ask: MrReviewAsk, notes: { draft: PrDraft; position: MrPosition }[], warn: (line: string) => void): Promise<void> {
  const sent: Sent = { notes: [], approved: false };
  try {
    for (const { draft, position } of notes) sent.notes.push(await createDraft(api, route, draft, position));
    if (ask.event === 'approve') {
      await approve(api, route, ask.head);
      sent.approved = true;
    }
    if (ask.event !== 'approve' || notes.length > 0 || ask.body !== '') await publish(api, route, ask);
  } catch (err) {
    await rollBack(api, route, sent, warn);
    throw err;
  }
}

/** POST …/review on a GitLab MR (#1060): the stale-head, own-MR and pending-drafts checks, then the drafts as draft notes, the approval and
 * bulk_publish with the summary and the event; a change request then checks GitLab recorded it. The guard is the caller's (written). */
export async function sendMrReview(api: GitlabApi, path: string, iid: number, guard: MrGuard, ask: MrReviewAsk, drafts: PrDraft[], warn: (line: string) => void): Promise<{ downgraded: boolean }> {
  const route = mrRoute(path, iid);
  const refs = await stillAt(api, route, guard, ask.head);
  const account = ask.event === 'comment' ? undefined : await accountName(api);
  if (account === guard.author) throw new MrReviewRefused('own');
  if (await hasPendingDrafts(api, route)) throw new MrReviewRefused('pending');
  const positions = await positionsOf(api, route, refs, drafts.map((draft) => draft.anchor));
  await writeReview(api, route, ask, drafts.map((draft, i) => ({ draft, position: positions[i] })), warn);
  if (ask.event !== 'request_changes' || account === undefined) return { downgraded: false };
  return { downgraded: !(await changesRequested(api, route, account, warn)) };
}
