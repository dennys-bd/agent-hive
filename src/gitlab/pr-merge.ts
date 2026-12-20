// A merge request's merge on GitLab (#1061): the guard every check of the merge reads, the project's methods read again at merge time, and the
// merge itself at the head the page showed. Every call goes through the host account's GitlabApi; one that got no answer is GitlabUnreachable.
import { isObject } from '../pr-checks.js';
import { PrNotFound } from '../pr-github.js';
import { methodsOf } from '../read-model/gitlab-details.js';
import type { MergeMethod } from '../types.js';
import { type GitlabApi, GitlabHttpError, projectPath } from './api.js';
import { mrRoute, reached } from './changes.js';
import { found } from './pr-writes.js';

const HTTP_CONFLICT = 409;

/** The MR as the merge's guard reads it: GitLab's state (`opened`, `merged`, `closed`, `locked`), its head, its draft flag, its
 * detailed_merge_status as REST writes it (lower case), and whether the account may merge it. base and branch (#1240): its target branch, and its own
 * unless it comes from a fork. */
export interface MergeGuard { state: string; sha: string; draft: boolean; detailedMergeStatus: string; canMerge: boolean; base?: string; branch?: string }

/** GitLab refused the merge's sha: the MR's head moved after the guard read it. */
export class MrHeadMoved extends Error {
  constructor() {
    super('the merge request head moved');
    this.name = 'MrHeadMoved';
  }
}

/** One read holds every check the merge needs (#1061); a 404 is PrNotFound, a field missing or of another type throws, as mrGuard's. */
export async function mergeGuard(api: Pick<GitlabApi, 'get'>, path: string, iid: number): Promise<MergeGuard> {
  const { body } = await found(api.get(mrRoute(path, iid)), () => new PrNotFound());
  const mr = isObject(body) ? body : {};
  const { state, sha, draft, detailed_merge_status: status } = mr;
  const canMerge = isObject(mr.user) ? mr.user.can_merge : undefined;
  if (typeof state !== 'string' || typeof sha !== 'string' || typeof draft !== 'boolean' || typeof status !== 'string' || typeof canMerge !== 'boolean') {
    throw new Error('gitlab api: the merge request answer lacks a merge guard field');
  }
  const { source_branch: branch, target_branch: base } = mr;
  const isOwn = mr.source_project_id !== undefined && mr.source_project_id === mr.target_project_id;
  return { state, sha, draft, detailedMergeStatus: status, canMerge, ...(typeof base === 'string' ? { base } : {}), ...(isOwn && typeof branch === 'string' ? { branch } : {}) };
}

/** The methods the project allows now (#1056's methodsOf): a stale stored value never decides a merge. */
export async function projectMethods(api: Pick<GitlabApi, 'get'>, path: string): Promise<MergeMethod[]> {
  const { body } = await reached(api.get(`projects/${projectPath(path)}`));
  return methodsOf(body);
}

/** The merge, at `head`: GitLab applies the project's merge method, so the asked method only decides squash, always sent so a project whose
 * squash default is on does not squash a merge. GitLab's 409 is a head that moved after the guard: MrHeadMoved. */
export async function mergeMr(api: Pick<GitlabApi, 'put'>, path: string, iid: number, { head, squash }: { head: string; squash: boolean }): Promise<void> {
  try {
    await reached(api.put(`${mrRoute(path, iid)}/merge`, { sha: head, squash }));
  } catch (err) {
    throw err instanceof GitlabHttpError && err.status === HTTP_CONFLICT ? new MrHeadMoved() : err;
  }
}
