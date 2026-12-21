// What the new-source dialog and a ClickUp source's detail share (#1249): the ClickUp workspace select, the scope field, its notices and
// refusal, the field of the List new tasks go to, and the no-workspace line.
import { type ReactNode, useEffect } from 'react';
import { ClickupScopePicker } from '@/components/settings/ClickupScopePicker';
import { ConnectionsLink, JiraReadNotice, JiraSelect, type ReadNoticeCopy } from '@/components/settings/JiraControls';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useClickupScopes } from '@/hooks/use-clickup-scopes';
import { t } from '@/i18n';
import { type ClickupDraft, listsUnder, refusalText, type ScopeRefusal, treeKey } from '@/lib/settings-clickup';
import { withCurrent } from '@/lib/settings-jira';
import type { SourceReadError } from '@/lib/source-read-error';
import type { ClickupScopeEntry, ClickupTeamStatus } from '../../../types';

const FIELD = 'flex flex-col gap-2'; // SourceDetail's label-over-control cell
const HINT = 'text-muted-foreground text-xs';

export const CLICKUP_READ_COPY: ReadNoticeCopy = {
  notConnected: 'settings.source.clickup.error.notConnected', rateLimited: 'settings.source.clickup.error.rateLimited',
  rateLimitedNoTime: 'settings.source.clickup.error.rateLimitedNoTime', failed: 'settings.source.clickup.error.failed',
};

/** What the ClickUp workspace select offers: the connected ones (#1243). */
export const connectedTeams = (teams?: readonly ClickupTeamStatus[]): ClickupTeamStatus[] => (teams ?? []).filter((team) => team.state === 'connected');

/** The connected ClickUp workspaces, and a saved one no longer connected, by its stored name. */
export function ClickupTeamSelect({ id, value, anchor, onPick }: { id: string; value: string; anchor?: string; onPick(team: string): void }): ReactNode {
  const { teams } = useClickupScopes();
  const choices = withCurrent(value, connectedTeams(teams).map((c) => c.team))
    .map((team) => ({ value: team, label: teams?.find((c) => c.team === team)?.teamName ?? team }));
  return <JiraSelect id={id} label="settings.source.clickup.team" value={value} choices={choices} placeholder="settings.source.clickup.teamPlaceholder" anchor={anchor} onPick={onPick} />;
}

interface ScopeFieldProps { id: string; clickup: ClickupDraft; taken: Readonly<Record<string, string>>; refusal?: ScopeRefusal; anchor?: string; onPick(entry: ClickupScopeEntry): void }

export function ClickupScopeField({ id, clickup, taken, refusal, anchor, onPick }: ScopeFieldProps): ReactNode {
  return (
    <div id={anchor} className={FIELD}>
      <Label htmlFor={`${id}-scope`}>{t('settings.source.clickup.scope')}</Label>
      <ClickupScopePicker
        id={`${id}-scope`} team={clickup.team} value={clickup.scope} taken={taken} disabled={clickup.team === ''}
        isInvalid={refusal !== undefined} describedBy={refusal === undefined ? undefined : `${id}-refusal`} onPick={onPick}
      />
    </div>
  );
}

interface NoticesProps { id: string; team: string; error?: SourceReadError; refusal?: ScopeRefusal; onOpenConnections(): void }

/** Under the scope: the team's read in flight or its failure, else the row's (its columns'), then the nested refusal. */
export function ClickupScopeNotices({ id, team, error, refusal, onOpenConnections }: NoticesProps): ReactNode {
  const { reading, teamErrors } = useClickupScopes();
  return (
    <>
      {reading[team] && <p className={HINT}>{t('settings.source.clickup.reading')}</p>}
      <JiraReadNotice error={teamErrors[team] ?? error} copy={CLICKUP_READ_COPY} onOpenConnections={onOpenConnections} />
      {refusal !== undefined && <p id={`${id}-refusal`} role="alert" className="text-destructive text-xs">{refusalText(refusal)}</p>}
    </>
  );
}

/** Where new tasks go: fixed to a List scope, else one of the scope's Lists, the first preset once the scope's tree answers. */
export function CreateListField({ id, clickup, anchor, onPick }: { id: string; clickup: ClickupDraft; anchor?: string; onPick(createList: string): void }): ReactNode {
  const { trees } = useClickupScopes();
  const tree = trees[treeKey(clickup.team, clickup.scope.space)] ?? [];
  const lists = listsUnder(tree, clickup.scope);
  const first = lists[0];
  // the tree may answer after the pick, when withScope found no List yet: its first List is preset once it does
  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to the first List appearing only; createList and onPick are read fresh then
  useEffect(() => { if (clickup.createList === '' && first !== undefined) onPick(first); }, [first]);
  const nameOf = (list: string): string => tree.find((e) => e.path.list === list)?.name ?? list;
  const isFixed = clickup.scope.list !== undefined;
  return (
    <div className="grid grid-cols-[320px_minmax(0,1fr)] items-end gap-3">
      {isFixed
        ? (
          <div id={anchor} className={FIELD}>
            <Label htmlFor={`${id}-create-list`}>{t('settings.source.clickup.createList')}</Label>
            <Input id={`${id}-create-list`} disabled value={nameOf(clickup.createList)} />
          </div>
        )
        : <JiraSelect id={`${id}-create-list`} label="settings.source.clickup.createList" value={clickup.createList} choices={withCurrent(clickup.createList, lists).map((list) => ({ value: list, label: nameOf(list) }))} anchor={anchor} onPick={onPick} />}
      <p className={`pb-2.5 ${HINT}`}>{t(isFixed ? 'settings.source.clickup.createListFixed' : 'settings.source.clickup.createListHint')}</p>
    </div>
  );
}

/** No connected ClickUp workspace: the line and its link to connections, as Jira's no-site line. */
export function ClickupNoTeam({ onOpenConnections }: { onOpenConnections(): void }): ReactNode {
  return <p className={HINT}><span>{t('settings.source.clickup.noTeam')}</span> · <ConnectionsLink onClick={onOpenConnections} /></p>;
}
