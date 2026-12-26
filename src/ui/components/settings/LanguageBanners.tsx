import { CircleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { NO_NODE } from '@/components/settings/language-machines';
import { PageLink } from '@/components/settings/MachineRow';
import { t } from '@/i18n';
import { GIT_SITE } from '@/lib/git-link';
import { distroOf, nodeProblem } from '@/lib/machines';
import type { MachineRead, PageInstalls } from '@/lib/settings-languages';
import { GIT_FOR_WINDOWS_URL } from '../../../git-for-windows.js';
import { LOCAL_MACHINE, type MachineId } from '../../../types.js';

// needsGit: with WSL alone; without it, the card's own line (#1342) says so and installs it
interface LanguageBannersProps { installs: PageInstalls; needsGit: boolean; hasWinget: boolean; onCheck(machine: MachineId): void; onMachines(): void }

const JOIN = ' · ';

// isNote: nothing is wrong, so no alert (#1314)
function Banner({ isNote = false, children }: { isNote?: boolean; children: ReactNode }) {
  return <p className="flex items-start gap-1.5 border-b px-5 py-3 text-xs">{!isNote && <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />}<span>{children}</span></p>;
}

function LinkButton({ isBusy = false, onClick, children }: { isBusy?: boolean; onClick(): void; children: ReactNode }) {
  // aria-disabled, not disabled: the button keeps its focus while the distro is read
  return <button type="button" className="text-review aria-disabled:cursor-default aria-disabled:text-muted-foreground" aria-disabled={isBusy || undefined} onClick={() => { if (!isBusy) onClick(); }}>{children}</button>;
}

// The reason a distro is unread, kept while it is asked again
const reasonOf = (machine: MachineRead): string | undefined => {
  if (machine.read === 'refused') return machine.reason;
  return machine.read === 'reading' ? machine.was : undefined;
};

function DistroBanner({ machine, reason, onCheck, onMachines }: Pick<LanguageBannersProps, 'onCheck' | 'onMachines'> & { machine: MachineRead; reason: string }) {
  const distro = distroOf(machine.id);
  const isReading = machine.read === 'reading';
  const again = <LinkButton isBusy={isReading} onClick={() => onCheck(machine.id)}>{t(isReading ? 'settings.install.checking' : 'settings.install.do.recheck')}</LinkButton>;
  const ofNode = reason === 'node_needed' ? undefined : nodeProblem(reason, distro); // a used distro is never node_needed for long
  if (ofNode !== undefined) return <Banner isNote={ofNode.isNote}>{t(ofNode.key, ofNode.vars)}{JOIN}{again}</Banner>;
  if (NO_NODE.includes(reason)) return <Banner>{t('settings.languages.node', { distro })}{' '}<LinkButton onClick={onMachines}>{t('settings.machines.how')}</LinkButton>{JOIN}{again}</Banner>;
  return <Banner>{reason === 'stopped' ? t('settings.languages.stopped', { distro }) : t('settings.languages.unreachable', { distro, reason })}{JOIN}{again}</Banner>;
}

/** What keeps a machine's language servers from being read or installed (#1350), once per machine and above the list: the cause is the
 *  machine's, not each server's. */
export function LanguageBanners({ installs, needsGit, hasWinget, onCheck, onMachines }: LanguageBannersProps) {
  return (
    <>
      {needsGit && installs.machines.some((m) => m.id === LOCAL_MACHINE) && (
        <Banner>{t('settings.languages.git')}{' '}<PageLink url={GIT_FOR_WINDOWS_URL} label={GIT_SITE} />{hasWinget && <>{JOIN}<LinkButton onClick={onMachines}>{t('settings.install.do.install')}</LinkButton></>}</Banner>
      )}
      {installs.machines.map((machine) => {
        const reason = reasonOf(machine);
        return machine.id === LOCAL_MACHINE || reason === undefined ? null : <DistroBanner key={machine.id} machine={machine} reason={reason} onCheck={onCheck} onMachines={onMachines} />;
      })}
    </>
  );
}
