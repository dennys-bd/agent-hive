// Git for Windows missing on a Windows without WSL (#1342): one line where it matters, which installs it right there, since such a Windows has
// no machines card. settings.hv.html is authoritative for the words and the layout.
import { CircleAlertIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { PageLink } from '@/components/settings/MachineRow';
import { Running, useWingetAction } from '@/components/settings/WingetAction';
import { t } from '@/i18n';
import { GIT_SITE } from '@/lib/git-link';
import { gitLack, type MachinesRead } from '@/lib/machines';
import { toast } from '@/lib/toast';

type Place = 'workspaces' | 'card' | 'languages';
interface GitForWindowsLineProps { read: MachinesRead; place: Place }

const SENTENCE = { workspaces: 'settings.git.workspaces', card: 'settings.git.card', languages: 'settings.git.languages' } as const;
const FAILURE = { failed: 'settings.git.failed', notFound: 'settings.git.notFound' } as const;

// Nothing on these pages looks at the machine again, so a Git installed from the site would stay missing until a restart. Answers what arms it:
// each return to the window then checks, since the first may come before the installer ends
function useCheckOnReturn(recheck: MachinesRead['recheck'], isBusy: boolean): () => void {
  const isArmed = useRef(false);
  const isChecking = useRef(false);
  const latest = useRef({ recheck, isBusy });
  useEffect(() => { latest.current = { recheck, isBusy }; });
  useEffect(() => {
    const onFocus = (): void => {
      if (!isArmed.current || isChecking.current || latest.current.isBusy) return;
      isChecking.current = true;
      latest.current.recheck()
        .catch(() => toast.error(t('settings.workspaces.machineCheckFailed')))
        .finally(() => { isChecking.current = false; });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  return () => { isArmed.current = true; };
}

function Line({ read, place, url }: GitForWindowsLineProps & { url: string }) {
  const action = useWingetAction('git', read);
  const armCheck = useCheckOnReturn(read.recheck, action.isBusy);
  const hasWinget = read.host.winget === true; // an old job may be held after winget went
  const isQuiet = place === 'card'; // the page's own line says the same job aloud
  return (
    <div className={`flex items-start gap-1.5 text-foreground text-xs leading-4 ${place === 'languages' ? 'border-b px-5 py-3' : ''}`}>
      <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
        <span>{t(SENTENCE[place])}</span>{' '}
        {/* -my-1: cancel is taller than the line, and would push the text off the alert's height */}
        {hasWinget && action.isRunning ? <span className="-my-1"><Running action={action} isQuiet={isQuiet} /></span> : (
          <span>
            <PageLink url={url} label={GIT_SITE} onOpen={armCheck} />
            {hasWinget && <>{' · '}<button ref={action.button} type="button" className="text-review hover:underline disabled:opacity-50" disabled={action.isBusy} onClick={action.install}>{t('settings.install.do.install')}</button></>}
          </span>
        )}
        {hasWinget && action.failure !== undefined && <span role={isQuiet ? undefined : 'alert'} className="basis-full">{t(FAILURE[action.failure])}</span>}
      </div>
    </div>
  );
}

/** The line, or nothing: with WSL the machines card says it, and before an answer, or off Windows, nothing is known to be missing. */
export function GitForWindowsLine({ read, place }: GitForWindowsLineProps) {
  const lack = gitLack(read.machines);
  if (read.host.wsl !== false || lack === undefined) return null;
  return <Line read={read} place={place} url={lack.url} />;
}
