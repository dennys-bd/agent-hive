// A refused action's toast (#1320). Out of toast.ts, so a test that mocks the toast still sees what this one shows.
import { GIT_FOR_WINDOWS_URL } from '../../git-for-windows.js';
import { GIT_SITE, splitGitLink } from './git-link.js';
import { refusalText, refusedIn } from './removal-refusal.js';
import { toast } from './toast.js';

const LINK_LEAD = /:\s*$/; // what joins the line to its URL

/** A refusal's line without Git for Windows' URL, for a toast that has it as a button; undefined for any other line. */
export const gitTitle = (message: string): string | undefined => splitGitLink(message)?.before.replace(LINK_LEAD, '');

/** An error toast. A delete git refused (#1392) is worded here from its code, its files on lines of their own. A line with Git for Windows' URL
 * shows without it, and the URL is the toast's button; any other keeps the report action. */
export function refusalToast({ message, body }: { message: string; body?: unknown }): void {
  const refused = refusedIn(body);
  if (refused !== undefined) {
    toast.error(refusalText(refused), { classNames: { title: 'whitespace-pre-wrap' } });
    return;
  }
  const title = gitTitle(message);
  if (title === undefined) {
    toast.error(message);
    return;
  }
  toast.error(title, { action: { label: GIT_SITE, onClick: () => window.open(GIT_FOR_WINDOWS_URL, '_blank', 'noreferrer') } });
}
