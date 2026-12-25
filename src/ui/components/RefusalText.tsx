import { GIT_SITE, splitGitLink } from '@/lib/git-link';
import { GIT_FOR_WINDOWS_URL } from '../../git-for-windows';

/** A refusal's line with Git for Windows' URL as a link (#1320); any other text as it is. */
export function RefusalText({ text }: { text: string }) {
  const link = splitGitLink(text);
  if (link === undefined) return <>{text}</>;
  return <>{link.before}<a href={GIT_FOR_WINDOWS_URL} target="_blank" rel="noreferrer" className="underline">{GIT_SITE}</a>{link.after}</>;
}
