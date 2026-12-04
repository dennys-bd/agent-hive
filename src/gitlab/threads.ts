// A merge request's threads and review-request times on GitLab (#1058), off one REST discussions listing, in the shapes GitHub's reads give
// (PrThread, the request times), so pull_changes and the page read both hosts alike. Pure: no node module, no call.
import { isObject, readable } from '../pr-checks.js';
import { PR_PAGE } from '../pr-github.js';
import type { PullChangesRow } from '../read-model/rows.js';
import type { LineAnchor, PrComment, PrThread } from '../types.js';

type Json = Record<string, unknown>;
type RequestTime = PullChangesRow['requestTimes'][number];

// GitLab's system note of a review request names one, two or a list of usernames: `@a`, `@a and @b`, `@a, @b, and @c`
const REQUESTED = /^requested review from (@[\w.-]+(?:(?:, and |, | and )@[\w.-]+)*)/;
const MENTION = /@([\w.-]+)/g;

const lineOf = (value: unknown): number | undefined => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : undefined);
const notesOf = (discussion: unknown): Json[] => (isObject(discussion) && Array.isArray(discussion.notes) ? (discussion.notes as unknown[]).filter(isObject) : []);
// a deleted account answers a null author, as GitHub's ghost
const usernameOf = (author: unknown): string => (isObject(author) && typeof author.username === 'string' ? author.username : 'ghost');
const nameOf = (value: unknown): string => (typeof value === 'string' ? value : 'unknown');

function text(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name} is not a string`);
  return value;
}

// Node 5's Design: a thread is a resolvable diff discussion; a general comment, a system note or an image-less reply chain is none
export function isThread(discussion: unknown): boolean {
  const first = notesOf(discussion)[0];
  return first !== undefined && first.type === 'DiffNote' && first.resolvable === true && isObject(first.position);
}

// The first line of a multi-line note, on the anchor's side; none: a single line
function rangeStart(range: unknown, side: LineAnchor['side']): number | undefined {
  const start = isObject(range) ? range.start : undefined;
  return isObject(start) ? lineOf(side === 'new' ? start.new_line : start.old_line) : undefined;
}

// Where a note sits: a text position on the new side when it has a new line (a context line has both, and the diff pane draws it there),
// else the old; a file position 0 to 0, as GitHub's file-level thread. An image position, or a text one with no line, throws: readable skips it
function anchorOf(position: Json): { anchor: LineAnchor; subject: PrThread['subject'] } {
  const path = text(position.new_path, 'new_path'); // a deleted file's new_path is its old one
  if (position.position_type === 'file') return { anchor: { path, side: 'new', start: 0, end: 0 }, subject: 'file' };
  if (position.position_type !== 'text') throw new Error(`${nameOf(position.position_type)} position`);
  const side = lineOf(position.new_line) === undefined ? 'old' : 'new';
  const end = lineOf(side === 'new' ? position.new_line : position.old_line);
  if (end === undefined) throw new Error('no line');
  const start = rangeStart(position.line_range, side) ?? end;
  return { anchor: { path, side, start: Math.min(start, end), end }, subject: 'line' };
}

function commentOf(note: Json): PrComment {
  if (!Number.isSafeInteger(note.id)) throw new Error('note id is not a number');
  return { id: String(note.id), author: usernameOf(note.author), at: text(note.created_at, 'created_at'), text: text(note.body, 'body') };
}

// REST answers every note of a discussion, so more is always false. outdated: GitLab's own rule, the first note placed on another head
function threadOf(discussion: unknown, head: string): PrThread {
  const notes = notesOf(discussion);
  const position = notes[0]?.position;
  if (!isObject(discussion) || !isObject(position)) throw new Error('thread is not a diff discussion');
  const resolvable = notes.filter((note) => note.resolvable === true);
  return {
    id: text(discussion.id, 'discussion id'), ...anchorOf(position), outdated: position.head_sha !== head,
    resolved: resolvable.length > 0 && resolvable.every((note) => note.resolved === true), more: false,
    comments: notes.filter((note) => note.system !== true).map(commentOf),
  };
}

/** The MR's threads (#1058): its resolvable diff discussions, the first PR_PAGE in the listing's order (oldest first), truncated past it. */
export function threadsOf(discussions: unknown[], head: string, skip: (reason: string) => void = () => undefined): { threads: PrThread[]; truncated: boolean } {
  const candidates = discussions.filter(isThread);
  return { threads: readable(candidates.slice(0, PR_PAGE), (discussion) => threadOf(discussion, head), skip), truncated: candidates.length > PR_PAGE };
}

/** The review-request times of the discussions' system notes (#1058), oldest first as requestTimesOf answers GitHub's timeline, so
 * withRequestTimes keeps the latest per reviewer. GitLab has no team reviewers. A phrasing REQUESTED does not read leaves no time. */
export function requestTimesOfNotes(discussions: unknown[]): RequestTime[] {
  return discussions.flatMap(notesOf).flatMap((note) => {
    const match = note.system === true && typeof note.body === 'string' ? REQUESTED.exec(note.body) : null;
    if (match === null || typeof note.created_at !== 'string') return [];
    const at = note.created_at;
    return [...match[1].matchAll(MENTION)].map(([, reviewer]) => ({ reviewer, team: false, at }));
  }).sort((a, b) => a.at.localeCompare(b.at));
}
