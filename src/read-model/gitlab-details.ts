import type { MergeMethod, PrClosingIssue } from '../types.js';
import { MR_FIELDS, type MrRows, mrRowsOf, nextOf, nodesOf, projectOf, repoRowOf, usernameOf } from './gitlab-normalize.js';
import { countOf, flagOf, type Json, listOf, objectOf, textOf, WireError } from './normalize.js';
import type { CommentRow, PullKey, PullPage, RepoRow, ReviewRow } from './rows.js';
import { lastOpinionsOf } from './views.js';

// A PR page's own read of a GitLab MR (#1056): one GraphQL query for its fields, reviewers, approvers and first 100 notes, the notes past
// them by their cursor, and two REST reads for the merge settings and the closing issues

const NOTES = `notes(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { id body system createdAt updatedAt author { username } position { __typename } }
    }`;

/** One MR's page (#1056): the project's own fields, the MR's list fields (MR_FIELDS), its page fields and its first 100 notes. */
export const GITLAB_MR_PAGE_QUERY = `query($fullPath: ID!, $iid: String!, $after: String) {
  project(fullPath: $fullPath) {
    lastActivityAt userPermissions { pushCode }
    mergeRequest(iid: $iid) {
      ${MR_FIELDS}
      sourceBranch targetBranch commitCount diffStatsSummary { additions deletions }
      sourceProject { namespace { fullPath } } targetProject { namespace { fullPath } }
      ${NOTES}
    }
  }
}`;

/** The next 100 notes of an MR (#1056), past the page query's first. */
export const GITLAB_MR_NOTES_QUERY = `query($fullPath: ID!, $iid: String!, $after: String) {
  project(fullPath: $fullPath) { mergeRequest(iid: $iid) { ${NOTES} } }
}`;

/** One note of an MR (#1056). isDiff: it has a diff position, so it belongs to a thread (#1058) and is never a general comment. */
export interface MrNote { id: string; body: string; system: boolean; createdAt: string; updatedAt: string; author: string | null; isDiff: boolean }

/** GITLAB_MR_PAGE_QUERY's answer as rows (#1056): the MR's list rows, the repos row (methods: none, the REST read sets them), the page
 * fields, the approvers, the first notes, and the notes cursor when more follow. */
export interface MrPageRead { mr: MrRows; repo: RepoRow; page: PullPage; approvedBy: string[]; notes: MrNote[]; notesNext?: string }

function noteOf(value: unknown): MrNote {
  const note = objectOf(value, 'note');
  return {
    id: textOf(note, 'id'), body: textOf(note, 'body'), system: flagOf(note, 'system'), createdAt: textOf(note, 'createdAt'),
    updatedAt: textOf(note, 'updatedAt'), author: usernameOf(note.author), isDiff: note.position !== null && note.position !== undefined,
  };
}

function notesPageOf(mr: Json): { notes: MrNote[]; next?: string } {
  const connection = objectOf(mr.notes, 'notes');
  const next = nextOf(connection);
  return { notes: nodesOf(connection, 'notes').map(noteOf), ...(next === undefined ? {} : { next }) };
}

// A fork GitLab deleted answers a null project, and a project may answer no namespace: no owner to name
function ownerOf(value: unknown, what: string): string {
  if (value === null || value === undefined) return '';
  const { namespace } = objectOf(value, what);
  return namespace === null || namespace === undefined ? '' : textOf(objectOf(namespace, 'namespace'), 'fullPath');
}

const usernamesOf = (value: unknown, what: string): string[] => listOf(objectOf(value, what).nodes, what, 'username');

// An MR with no diff yet has no stats and may have no commit count: zeros, as the page shows a PR no poll reached. GitLab has no team reviewers
function pullPageOf(mr: Json): PullPage {
  const stats = mr.diffStatsSummary === null ? undefined : objectOf(mr.diffStatsSummary, 'diffStatsSummary');
  return {
    headRef: textOf(mr, 'sourceBranch'), baseRef: textOf(mr, 'targetBranch'),
    headOwner: ownerOf(mr.sourceProject, 'sourceProject'), baseOwner: ownerOf(mr.targetProject, 'targetProject'),
    commits: mr.commitCount === null ? 0 : countOf(mr, 'commitCount'),
    additions: stats === undefined ? 0 : countOf(stats, 'additions'), deletions: stats === undefined ? 0 : countOf(stats, 'deletions'),
    requested: usernamesOf(mr.reviewers, 'reviewers').map((reviewer) => ({ reviewer, team: false })),
  };
}

/** GITLAB_MR_PAGE_QUERY's answer (#1056): 'gone' when the project has no such MR; 'unknown' for a state mrState does not know, which is
 * never stored, as the round skips it. A null project and an answer of the wrong shape throw: no field is guessed. */
export function mrPageRowsOf(host: string, source: string, repository: string, body: unknown): MrPageRead | 'gone' | 'unknown' {
  const project = projectOf(body, repository);
  if (project.mergeRequest === null) return 'gone';
  const json = objectOf(project.mergeRequest, 'mergeRequest');
  const mr = mrRowsOf(source, repository, json);
  if (mr === undefined) return 'unknown';
  const { notes, next } = notesPageOf(json);
  return {
    mr, repo: repoRowOf(host, source, repository, project), page: pullPageOf(json), approvedBy: usernamesOf(json.approvedBy, 'approvedBy'), notes,
    ...(next === undefined ? {} : { notesNext: next }),
  };
}

/** GITLAB_MR_NOTES_QUERY's answer (#1056). An MR gone between two pages throws: this refetch fails, and the next one reads it gone. */
export function mrNotesPageOf(repository: string, body: unknown): { notes: MrNote[]; next?: string } {
  return notesPageOf(objectOf(projectOf(body, repository).mergeRequest, 'mergeRequest'));
}

// The number GitLab's #note_<n> anchor takes: the last segment of the note's global id
const noteNumber = (id: string): string => id.slice(id.lastIndexOf('/') + 1);

/** The MR's general comments (#1056): its user notes without a diff position, never a system line, and never a diff note, which is a
 * thread's (#1058). Each is linked on the MR's page. */
export function commentsOf(key: PullKey, mrUrl: string, notes: readonly MrNote[]): CommentRow[] {
  return notes.filter((note) => !note.system && !note.isDiff).map((note) => ({
    source: key.source, nodeId: note.id, issueNodeId: key.nodeId, repository: key.repository, url: `${mrUrl}#note_${noteNumber(note.id)}`,
    author: note.author, body: note.body, createdAt: note.createdAt, updatedAt: note.updatedAt,
  }));
}

// GitLab gives no time for an approval or a change request; the system note that says it does (spec, "Reviews")
const SYSTEM_REVIEWS = new Map<string, ReviewRow['state']>([
  ['approved this merge request', 'APPROVED'], ['unapproved this merge request', 'DISMISSED'], ['requested changes', 'CHANGES_REQUESTED'],
]);

/** The reviews the MR's system notes tell (#1056): each a review with the note's id, author and time, and an empty body. */
export function noteReviewsOf(key: PullKey, notes: readonly MrNote[]): ReviewRow[] {
  return notes.flatMap((note): ReviewRow[] => {
    const state = note.system ? SYSTEM_REVIEWS.get(note.body.trim()) : undefined;
    return state === undefined ? [] : [{
      source: key.source, nodeId: note.id, pullNodeId: key.nodeId, repository: key.repository, author: note.author, state, body: '', submittedAt: note.createdAt,
    }];
  });
}

/** The reviews that bring the stored opinions in step with GitLab's approvedBy (#1056): an approver whose last opinion is no approval gets
 * one, and an author whose last opinion is an approval GitLab no longer counts gets a dismissal (a reset on push leaves no note). Both carry
 * the MR's updatedAt and an id naming the MR, the state, the author and that time, so a refetch with nothing new writes nothing. */
export function approvalFixesOf(key: PullKey, updatedAt: string, stored: readonly ReviewRow[], approvedBy: readonly string[]): ReviewRow[] {
  const last = lastOpinionsOf(stored);
  const synthetic = (author: string, state: ReviewRow['state']): ReviewRow => ({
    source: key.source, nodeId: `${key.nodeId}/${state}/${author}/${updatedAt}`, pullNodeId: key.nodeId, repository: key.repository,
    author, state, body: '', submittedAt: updatedAt,
  });
  const missing = approvedBy.filter((author) => last.get(author) !== 'APPROVED').map((author) => synthetic(author, 'APPROVED'));
  const reset = [...last].filter(([author, state]) => state === 'APPROVED' && !approvedBy.includes(author)).map(([author]) => synthetic(author, 'DISMISSED'));
  return [...missing, ...reset];
}

// A merge commit with or without a semi-linear history is GitHub's merge; a fast-forward, GitHub's rebase
const MERGE_METHODS = new Map<string, MergeMethod>([['merge', 'merge'], ['rebase_merge', 'merge'], ['ff', 'rebase']]);

/** The merge methods `projects/:id` allows (#1056): its merge_method, squash beside it unless squash_option is never, and only squash when it
 * is always. A merge_method the Hive does not know throws: no method is guessed. */
export function methodsOf(body: unknown): MergeMethod[] {
  const project = objectOf(body, 'project');
  const method = MERGE_METHODS.get(textOf(project, 'merge_method'));
  if (method === undefined) throw new WireError('merge_method');
  const squash = textOf(project, 'squash_option');
  if (squash === 'always') return ['squash'];
  return squash === 'never' ? [method] : [method, 'squash'];
}

/** `closes_issues` as the page's closes (#1056): each GitLab issue, its project from references.full. An external tracker's entry has no iid
 * and no GitLab project to link, so it is left out; GitLab's issues are not read until #792, so the page shows only the link. */
export function closesOf(entries: readonly unknown[]): PrClosingIssue[] {
  return entries.flatMap((value): PrClosingIssue[] => {
    const entry = objectOf(value, 'closes_issues');
    if (entry.iid === null || entry.iid === undefined) return [];
    const full = textOf(objectOf(entry.references, 'references'), 'full');
    return [{ repository: full.slice(0, full.lastIndexOf('#')), number: countOf(entry, 'iid'), url: textOf(entry, 'web_url') }];
  });
}
