// A merge request's conversation writes on GitLab (#1059): the open guard every write reads first, a general note, the title and
// description, and a thread's reply and resolve. Every call goes through the host account's GitlabApi; one that got no answer is GitlabUnreachable.
import { isObject } from '../pr-checks.js';
import { PrNotFound } from '../pr-github.js';
import type { IssueEdit } from '../repos/github-repos.js';
import { type GitlabApi, GitlabHttpError } from './api.js';
import { mrRoute, reached } from './changes.js';
import { isThread } from './threads.js';

const HTTP_NOT_FOUND = 404;
// A discussion's id is 40 lowercase hex: anything else names no thread and never reaches a GitLab path
const DISCUSSION_ID = /^[0-9a-f]{40}$/;

/** The MR as the guard reads it: GitLab's state (`opened`, `merged`, `closed`, `locked`), its updated_at as REST writes it, its head sha and its
 * author's username, which a review checks its head and one's own MR against (#1060). */
export interface MrGuard { state: string; updatedAt: string; sha: string; author: string }

/** A :thread that is no thread of the MR (#1059): malformed, unknown to GitLab, or a discussion that is no resolvable diff thread (#1058's rule). */
export class UnknownThread extends Error {
  constructor() {
    super('unknown thread');
    this.name = 'UnknownThread';
  }
}

/** One call: a fetch with no answer as GitlabUnreachable, GitLab's 404 as `missing`. The merge's guard reads through it too (#1061). */
export async function found<T>(call: Promise<T>, missing: () => Error): Promise<T> {
  try {
    return await reached(call);
  } catch (err) {
    throw err instanceof GitlabHttpError && err.status === HTTP_NOT_FOUND ? missing() : err;
  }
}

/** The MR's state, updated_at, head and author (#1059, #1060), read before every write as openPr reads a GitHub PR; a 404 is PrNotFound. */
export async function mrGuard(api: Pick<GitlabApi, 'get'>, path: string, iid: number): Promise<MrGuard> {
  const { body } = await found(api.get(mrRoute(path, iid)), () => new PrNotFound());
  const mr = isObject(body) ? body : {};
  const author = isObject(mr.author) ? mr.author.username : undefined;
  if (typeof mr.state !== 'string' || typeof mr.updated_at !== 'string' || typeof mr.sha !== 'string' || typeof author !== 'string') {
    throw new Error('gitlab api: the merge request answer has no state, updated_at, sha or author');
  }
  return { state: mr.state, updatedAt: mr.updated_at, sha: mr.sha, author };
}

/** A general note: GitLab's PR comment. */
export async function postNote(api: Pick<GitlabApi, 'post'>, path: string, iid: number, body: string): Promise<void> {
  await reached(api.post(`${mrRoute(path, iid)}/notes`, { body }));
}

/** The title and description, only the fields asked; GitLab names the body `description`. */
export async function editMr(api: Pick<GitlabApi, 'put'>, path: string, iid: number, edit: IssueEdit): Promise<void> {
  const { title, body } = edit;
  await reached(api.put(mrRoute(path, iid), { ...(title === undefined ? {} : { title }), ...(body === undefined ? {} : { description: body }) }));
}

/** The thread `id` names, as GitLab answers it now: its id, or UnknownThread. */
export async function discussionThread(api: Pick<GitlabApi, 'get'>, path: string, iid: number, id: string): Promise<string> {
  if (!DISCUSSION_ID.test(id)) throw new UnknownThread();
  const { body } = await found(api.get(`${mrRoute(path, iid)}/discussions/${id}`), () => new UnknownThread());
  if (!isThread(body)) throw new UnknownThread();
  return id;
}

/** A reply: a note in the thread's discussion. */
export async function replyToThread(api: Pick<GitlabApi, 'post'>, path: string, iid: number, thread: string, text: string): Promise<void> {
  await reached(api.post(`${mrRoute(path, iid)}/discussions/${thread}/notes`, { body: text }));
}

/** Resolve or reopen the thread: GitLab's own call, the flag in the query. */
export async function resolveThread(api: Pick<GitlabApi, 'put'>, path: string, iid: number, thread: string, resolved: boolean): Promise<void> {
  await reached(api.put(`${mrRoute(path, iid)}/discussions/${thread}?resolved=${String(resolved)}`, undefined));
}
