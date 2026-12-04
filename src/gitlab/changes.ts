// A merge request's changes on GitLab (#1058): its newest diff version as git's text, the discussions its threads and request times come
// from, and the MR's own head and divergence. Every read goes through the host account's GitlabApi; one that got no answer is GitlabUnreachable.
import { DiffTooLarge } from '../diff.js';
import { isObject } from '../pr-checks.js';
import { type GitlabApi, listAll, projectPath } from './api.js';

type Api = Pick<GitlabApi, 'get'>;

/** A diff version: the head it was computed at, and its files as `git diff` text. */
export interface MrVersion { head: string; diff: string }
/** The full read: the version, the discussions, and the MR's head (threadsHead) and divergence. */
export interface MrChangesRead extends MrVersion { threadsHead: string; discussions: unknown[]; behindBy?: number }
/** The revalidation: the discussions and the MR; version only when the MR's head left the row's. */
export interface MrRevalidation { threadsHead: string; discussions: unknown[]; behindBy?: number; version?: MrVersion }

/** A GitLab the read never got an answer from (#1058): the route's 503, as GitHubUnreachable. */
export class GitlabUnreachable extends Error {
  constructor() {
    super('could not reach GitLab');
    this.name = 'GitlabUnreachable';
  }
}

const DEFAULT_MODE = '100644';
// undici's `fetch failed` is a TypeError and AbortSignal.timeout's a TimeoutError: no answer at all. An answer GitLab gave (GitlabHttpError,
// a 401, a 429) passes as it is
const NO_ANSWER = new Set(['TimeoutError', 'AbortError']);
const isUnanswered = (err: unknown): boolean => err instanceof TypeError || (err instanceof Error && NO_ANSWER.has(err.name));
export const mrRoute = (path: string, iid: number): string => `projects/${projectPath(path)}/merge_requests/${iid}`;
// git's six octal digits; anything else (a line break would forge a header line) reads as the default
const modeOf = (value: unknown): string => (typeof value === 'string' && /^\d{6}$/.test(value) ? value : DEFAULT_MODE);

/** One GitLab read, a fetch that got no answer turned into GitlabUnreachable. */
export async function reached<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    throw isUnanswered(err) ? new GitlabUnreachable() : err;
  }
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`gitlab api: ${name} is not a text`);
  return value;
}

// A path goes unquoted into git's header lines: a line break in one would forge another file section for parseDiff
function headerText(value: unknown, name: string): string {
  const read = text(value, name);
  if (/[\r\n]/.test(read)) throw new Error(`gitlab api: ${name} holds a line break`);
  return read;
}

// One entry of a version's diffs as git's file section, with the extended header parseDiff reads the status and the rename from. A collapsed,
// too large or empty one is the header alone: a file with no hunks
function fileSection(value: unknown): string {
  const entry = isObject(value) ? value : {};
  const from = headerText(entry.old_path, 'old_path');
  const to = headerText(entry.new_path, 'new_path');
  const added = entry.new_file === true;
  const deleted = entry.deleted_file === true;
  const head = [
    `diff --git a/${from} b/${to}`,
    ...(added ? [`new file mode ${modeOf(entry.b_mode)}`] : []),
    ...(deleted ? [`deleted file mode ${modeOf(entry.a_mode)}`] : []),
    ...(entry.renamed_file === true ? [`rename from ${from}`, `rename to ${to}`] : []),
  ];
  const hunks = entry.collapsed === true || entry.too_large === true || typeof entry.diff !== 'string' ? '' : entry.diff;
  if (hunks === '') return `${head.join('\n')}\n`;
  // unidiff=true may open the text with the --- / +++ pair already; without it the text starts at the first @@
  const pair = hunks.startsWith('--- ') ? [] : [`--- ${added ? '/dev/null' : `a/${from}`}`, `+++ ${deleted ? '/dev/null' : `b/${to}`}`];
  return `${[...head, ...pair].join('\n')}\n${hunks.endsWith('\n') ? hunks : `${hunks}\n`}`;
}

/** `…/versions/:id`'s answer as its head and git's text (#1058). Every overflow state (GitLab cut the diff) is DiffTooLarge, the 413;
 * without_files and empty have no files; any other state but collected throws, without GitLab's text, which the 502 would show. */
export function diffOfVersion(body: unknown): MrVersion {
  const version = isObject(body) ? body : {};
  const head = text(version.head_commit_sha, 'head_commit_sha');
  const state = typeof version.state === 'string' ? version.state : '';
  if (state.startsWith('overflow')) throw new DiffTooLarge();
  if (state === 'without_files' || state === 'empty') return { head, diff: '' };
  if (state !== 'collected') throw new Error('gitlab api: a diff version in a state the Hive does not read');
  if (!Array.isArray(version.diffs)) throw new Error('gitlab api: a diff version with no diffs');
  return { head, diff: (version.diffs as unknown[]).map(fileSection).join('') };
}

// GitLab lists the versions newest first; an MR with none yet (its diff not computed) is an error, the route's 502
async function newestVersion(api: Api, route: string): Promise<MrVersion> {
  const { body } = await reached(api.get(`${route}/versions`));
  const newest: unknown = Array.isArray(body) ? body[0] : undefined;
  const id = isObject(newest) ? newest.id : undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error('gitlab api: the merge request has no diff version');
  return diffOfVersion((await reached(api.get(`${route}/versions/${id}?unidiff=true`))).body);
}

// The MR's head and how far its target moved past it, in one read
async function mrHeadOf(api: Api, route: string): Promise<{ threadsHead: string; behindBy?: number }> {
  const { body } = await reached(api.get(`${route}?include_diverged_commits_count=true`));
  const mr = isObject(body) ? body : {};
  const threadsHead = text(mr.sha, 'sha');
  return typeof mr.diverged_commits_count === 'number' ? { threadsHead, behindBy: mr.diverged_commits_count } : { threadsHead };
}

const discussionsOf = (api: Api, route: string): Promise<unknown[]> => reached(listAll(api, `${route}/discussions?per_page=100`));

/** The full read (#1058): the newest version, then the discussions, then the MR, so a push in between moves the MR's head away from the
 * version's, which the caller's head guard catches. */
export async function readMrChanges(api: Api, path: string, iid: number): Promise<MrChangesRead> {
  const route = mrRoute(path, iid);
  const version = await newestVersion(api, route);
  const discussions = await discussionsOf(api, route);
  return { ...version, discussions, ...(await mrHeadOf(api, route)) };
}

/** The revalidation (#1058): the discussions and the MR; the newest version only when the MR's head left keptHead, the stored row's. */
export async function revalidateMrChanges(api: Api, path: string, iid: number, keptHead: string): Promise<MrRevalidation> {
  const route = mrRoute(path, iid);
  const discussions = await discussionsOf(api, route);
  const head = await mrHeadOf(api, route);
  return head.threadsHead === keptHead ? { discussions, ...head } : { discussions, ...head, version: await newestVersion(api, route) };
}
