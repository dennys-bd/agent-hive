// The new-source dialog's ClickUp block (#1249): workspace, scope, notices and refusal, then the List new tasks go to.
import { useEffect } from 'react';
import { ClickupNoTeam, ClickupScopeField, ClickupScopeNotices, ClickupTeamSelect, connectedTeams, CreateListField } from '@/components/settings/ClickupControls';
import { useClickupScopes } from '@/hooks/use-clickup-scopes';
import type { NewClickupSource } from '@/hooks/use-new-clickup-source';
import { t } from '@/i18n';
import { NEW_SCOPE_ROW, type ScopedRow, takenScopes } from '@/lib/settings-clickup';
import type { ClickupScopeEntry } from '../../../types';

interface NewClickupSourceFieldsProps { id: string; source: NewClickupSource; scoped: readonly ScopedRow[]; onPickScope(entry: ClickupScopeEntry): void; onOpenConnections(): void }

export function NewClickupSourceFields({ id, source, scoped, onPickScope, onOpenConnections }: NewClickupSourceFieldsProps) {
  const { teams, loadTeams } = useClickupScopes();
  const connected = connectedTeams(teams);
  const only = connected.length === 1 ? connected[0].team : undefined;
  useEffect(() => { void loadTeams(true); }, [loadTeams]); // fresh: a workspace connected since the dialog last opened shows
  // biome-ignore lint/correctness/useExhaustiveDependencies: pre-picks the one connected workspace when the listing answers; the draft is read fresh then
  useEffect(() => { if (only !== undefined && source.clickup.team === '') source.pickTeam(only); }, [only]);
  if (teams !== undefined && connected.length === 0) return <ClickupNoTeam onOpenConnections={onOpenConnections} />;
  const { clickup, refusal } = source;
  return (
    <>
      <div className="flex flex-col gap-1">
        <ClickupTeamSelect id={`${id}-cu-team`} value={clickup.team} onPick={source.pickTeam} />
        <p className="text-muted-foreground text-xs">{t('settings.source.clickup.teamHint')}</p>
      </div>
      <ClickupScopeField id={id} clickup={clickup} taken={takenScopes(scoped, NEW_SCOPE_ROW)} refusal={refusal} onPick={(entry) => { source.pickScope(entry); onPickScope(entry); }} />
      <ClickupScopeNotices id={id} team={clickup.team} refusal={refusal} onOpenConnections={onOpenConnections} />
      {clickup.scope.space !== '' && <CreateListField id={id} clickup={clickup} onPick={source.setCreateList} />}
    </>
  );
}
