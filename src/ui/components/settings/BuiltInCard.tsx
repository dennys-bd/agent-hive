import { ArrowUpRightIcon } from 'lucide-react';
import { BUILT_INS, NO_BUILT_INS } from '../../../template';
import type { WorkspaceBuiltIns } from '../../../types';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Button } from '@/components/ui/button';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import type { SettingsSection } from '@/lib/settings-sections';
import { BUILT_IN_WHAT, builtInShown, type BuiltInName } from '@/lib/variable-view';

type Home = Extract<SettingsSection, 'workspaces' | 'execution' | 'flow'>;
const HOME: Record<BuiltInName, Home> = { workspace: 'workspaces', fork: 'workspaces', baseBranch: 'execution', nestedRepos: 'workspaces', gitlabHosts: 'flow' };
const LINE = 'grid min-h-5 grid-cols-[104px_minmax(0,1fr)] items-center gap-2';

function Values({ name, workspaces, builtIns }: { name: BuiltInName; workspaces: readonly string[]; builtIns: WorkspaceBuiltIns }) {
  const of = (workspace: string) => builtInShown(name, workspace, Object.hasOwn(builtIns, workspace) ? builtIns[workspace] : NO_BUILT_INS);
  if (name === 'gitlabHosts') { // the config's hosts, the same for every workspace: one line
    return <span className={LINE}><span className="text-muted-foreground text-xs">{t('variables.builtIns.all')}</span><span className="truncate font-mono text-[13px]">{of(workspaces[0] ?? '').text}</span></span>;
  }
  return workspaces.map((workspace) => {
    const { text, isAbsent } = of(workspace);
    return (
      <span key={workspace} className={LINE}>
        <span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs"><WorkspaceSquare name={workspace} /><span className="truncate">{workspace}</span></span>
        <span className={isAbsent ? 'text-[13px] text-muted-foreground' : 'truncate font-mono text-[13px]'}>{text}</span>
      </span>
    );
  });
}

/** What every template reads without listing it (#742, in Settings since #1262), from the sections the link leads to. */
export function BuiltInCard({ workspaces, builtIns, onSection }: { workspaces: readonly string[]; builtIns: WorkspaceBuiltIns; onSection(section: SettingsSection): void }) {
  return (
    <SettingsGroup title="variables.builtIns.title" hint="settings.variables.builtIns.hint" flush>
      <ul className="flex flex-col divide-y">
        {BUILT_INS.map((name) => (
          <li key={name} aria-label={name} className="grid grid-cols-[160px_minmax(0,1fr)_200px] gap-4 px-5 py-2.5">
            <span className="flex min-w-0 flex-col gap-1"><span className="font-medium font-mono text-[13px]">{name}</span><span className="text-muted-foreground text-xs">{t(BUILT_IN_WHAT[name])}</span></span>
            <span className="flex min-w-0 flex-col gap-1"><Values name={name} workspaces={workspaces} builtIns={builtIns} /></span>
            <span>
              <Button type="button" size="sm" variant="ghost" className="-ml-2 font-normal text-muted-foreground text-xs" aria-label={`${name}: ${t(`variables.builtIns.in.${HOME[name]}`)}`} onClick={() => onSection(HOME[name])}>
                {t(`variables.builtIns.in.${HOME[name]}`)}<ArrowUpRightIcon />
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </SettingsGroup>
  );
}
