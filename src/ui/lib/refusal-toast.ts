// A refused action's toast (#1320). Out of toast.ts, so a test that mocks the toast still sees what this one shows.
import { GIT_FOR_WINDOWS_URL } from '../../git-for-windows.js';
import { GIT_SITE, splitGitLink } from './git-link.js';
import { toast } from './toast.js';

const LINK_LEAD = /:\s*$/; // what joins the line to its URL

/** An error toast. A line with Git for Windows' URL shows without it, and the URL is the toast's button; any other keeps the report action. */
export function refusalToast({ message }: { message: string }): void {
  const link = splitGitLink(message);
  if (link === undefined) {
    toast.error(message);
    return;
  }
  toast.error(link.before.replace(LINK_LEAD, ''), { action: { label: GIT_SITE, onClick: () => window.open(GIT_FOR_WINDOWS_URL, '_blank', 'noreferrer') } });
}
