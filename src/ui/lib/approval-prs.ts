// The PRs an approval would merge, as this window last read them (#1240). Their commits go with every press, the ones with no list on screen included,
// so the server merges what was there when the approval began or the task was opened, never a push or a PR that came after.
import { getJson } from './api.js';
import type { MergeMethod } from '../../types.js';

export interface ApprovalPr { url: string; methods: MergeMethod[]; head?: string }

const shown = new Map<string, Readonly<Record<string, string>>>();
const reading = new Map<string, Promise<ApprovalPr[]>>(); // the window's host and the status box ask at once: one read answers both

function readOnce(activityId: string): Promise<ApprovalPr[]> {
  const under = reading.get(activityId);
  if (under !== undefined) return under;
  const read = getJson<{ prs: ApprovalPr[] }>(`/activities/${encodeURIComponent(activityId)}/approval/merge`).then(({ prs }) => prs).finally(() => reading.delete(activityId));
  reading.set(activityId, read);
  return read;
}

/** Reads an approval's PRs and keeps their commits for its press. `keeps`: a read nobody looks at, as when a PR joins the task, only adds the
 * commits of PRs not known yet, so a push to another one still refuses the press. */
export async function readApprovalPrs(activityId: string, keeps = false): Promise<ApprovalPr[]> {
  const prs = await readOnce(activityId);
  const heads = Object.fromEntries(prs.flatMap(({ url, head }) => (head === undefined ? [] : [[url, head]])));
  shown.set(activityId, { ...heads, ...(keeps ? shown.get(activityId) : {}) });
  return prs;
}

/** The commits of `urls` as last read; one not read yet is left out, and the server refuses the press. */
export const shownHeads = (activityId: string, urls: readonly string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(shown.get(activityId) ?? {}).filter(([url]) => urls.includes(url)));

/** Tests only: nothing read. */
export function forgetApprovalPrs(): void {
  shown.clear();
  reading.clear();
}
