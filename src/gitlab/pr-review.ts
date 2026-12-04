// A merge request's review on GitLab (#1060): a draft's anchor as GitLab's diff position, a line comment as a diff discussion, and (below) the
// popover's send as draft notes published together. Every refusal that can come before a write does. Every call goes through the host
// account's GitlabApi; one that got no answer is GitlabUnreachable.
import { createHash } from 'node:crypto';
import { type ParsedFile, parseDiff } from '../diff.js';
import { isObject } from '../pr-checks.js';
import type { DiffLine, LineAnchor } from '../types.js';
import type { GitlabApi } from './api.js';
import { diffOfVersion, mrRoute, reached } from './changes.js';
import type { MrGuard } from './pr-writes.js';

const HUNK_START = /^@@ -(\d+)(?:,\d+)? \+(\d+)/;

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
