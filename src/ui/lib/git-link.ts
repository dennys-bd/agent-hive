// Where a refusal's line names Git for Windows' site (#1320), so the page draws it as a link: the server words the line and sends plain text.
import { GIT_FOR_WINDOWS_URL } from '../../git-for-windows.js';

export const GIT_SITE = 'gitforwindows.org';

/** The text around the URL, or undefined when it does not hold it. */
export function splitGitLink(text: string): { before: string; after: string } | undefined {
  const at = text.indexOf(GIT_FOR_WINDOWS_URL);
  return at < 0 ? undefined : { before: text.slice(0, at), after: text.slice(at + GIT_FOR_WINDOWS_URL.length) };
}
