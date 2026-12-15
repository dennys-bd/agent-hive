// A wait's read of GitLab merge requests' reviews (#1185), reported as GitHub's (#1184): one GraphQL query per MR through its host's account. The
// reviewer's state says whether a request for changes stands; it carries no id, so the system note that recorded the request gives one. A
// failure costs only its own MR, or its host's MRs, and comes back as a line for the caller to log (eachMr).
import { REQUESTED_CHANGES_NOTE } from '../read-model/gitlab-details.js';
import { decisionOf, nodesOf, projectOf, usernameOf } from '../read-model/gitlab-normalize.js';
import { flagOf, type Json, objectOf, textOf, WireError } from '../read-model/normalize.js';
import type { PrReviewsRead } from '../types.js';
import type { GitlabApi } from './api.js';
import { eachMr, type MrEntry, type MrReads } from './pr-states.js';

/** A host's client as this read takes it, or none when the host has no account; merge-requests.ts' GitlabAccess fits it. */
export type GitlabGraphqlAccess = (host: string) => Promise<Pick<GitlabApi, 'graphql'> | undefined>;

// ponytail: the latest 100 activity notes only: a standing request whose note is older holds the condition and never fires; page backwards if one shows up
export const GITLAB_MR_REVIEWS_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      approved approvedBy { nodes { username } }
      reviewers { nodes { username mergeRequestInteraction { reviewState } } }
      notes(filter: ONLY_ACTIVITY, last: 100) { nodes { id system body createdAt author { username } } }
    }
  }
}`;

// Who asks for changes now: the state goes once the reviewer approves or is asked again, while the note stays
function askingOf(mr: Json): string[] {
  return nodesOf(mr.reviewers, 'reviewers').flatMap((value) => {
    const reviewer = objectOf(value, 'reviewers');
    const { mergeRequestInteraction: interaction } = reviewer;
    const state = interaction === null || interaction === undefined ? undefined : objectOf(interaction, 'mergeRequestInteraction').reviewState;
    return state === 'REQUESTED_CHANGES' ? [textOf(reviewer, 'username')] : [];
  });
}

// Each request's note, by its author: the latest one wins, the later in the list on a tie (GitLab lists them oldest first)
function requestNotes(mr: Json): Map<string, { id: string; at: number }> {
  const latest = new Map<string, { id: string; at: number }>();
  for (const value of nodesOf(mr.notes, 'notes')) {
    const note = objectOf(value, 'note');
    if (!flagOf(note, 'system') || textOf(note, 'body').trim() !== REQUESTED_CHANGES_NOTE) continue;
    const author = usernameOf(note.author);
    if (author === null) continue; // a deleted account
    const at = Date.parse(textOf(note, 'createdAt'));
    if (Number.isNaN(at)) throw new WireError('createdAt');
    if (at >= (latest.get(author)?.at ?? Number.NEGATIVE_INFINITY)) latest.set(author, { id: textOf(note, 'id'), at });
  }
  return latest;
}

// A field of the wrong shape throws, so the MR has no read and never counts as approved
function reviewsOf(url: string, repository: string, body: unknown): PrReviewsRead {
  const mr = objectOf(projectOf(body, repository).mergeRequest, 'mergeRequest');
  const notes = requestNotes(mr);
  return {
    url, decision: decisionOf(mr) ?? 'pending', changes: askingOf(mr).flatMap((name) => notes.get(name)?.id ?? []),
    approvals: nodesOf(mr.approvedBy, 'approvedBy').length,
  };
}

/** Each MR's reviews, as a wait's read takes them (#1185). A failed MR is a line in `failures`, never an entry in `reads`. */
export const readMrReviews = (urls: readonly string[], access: GitlabGraphqlAccess): Promise<MrReads<PrReviewsRead>> =>
  eachMr(urls, access, async (api, { url, link }: MrEntry) =>
    reviewsOf(url, link.repository, (await api.graphql(GITLAB_MR_REVIEWS_QUERY, { fullPath: link.repository, iid: String(link.number) })).body));
