// The ClickUp parts of a source's detail (#1249): kept out of SourceDetail.tsx for the 400-line and 50-line limits.
import { useEffect } from 'react';
import { ClickupScopeField, ClickupScopeNotices, ClickupTeamSelect, CreateListField } from '@/components/settings/ClickupControls';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useClickupScopes } from '@/hooks/use-clickup-scopes';
import { type MessageKey, t } from '@/i18n';
import { type ClickupDraft, EMPTY_CLICKUP, isClickupChosen, type ScopedRow, type ScopeRefusal, scopeRefusal, takenScopes, treeKey, withScope } from '@/lib/settings-clickup';
import type { SourceDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';

interface ClickupPartProps { id: string; source: SourceDraft; onChange(patch: Partial<SourceDraft>): void }

/** The ClickUp labels of the Settings search, each the anchor of its control: the source card's, then the clickup card's. */
export const CLICKUP_FIELD_LABELS: readonly MessageKey[] = ['settings.source.clickup.team', 'settings.source.clickup.scope'];
export const CLICKUP_KEY_LABELS: readonly MessageKey[] = ['settings.source.clickup.keys', 'settings.source.clickup.createList', 'settings.source.clickup.subtasks', 'settings.source.clickup.columns'];

/** This row's scope against the other ClickUp rows, named from what was read so far; the row never refuses its own scope. */
export function useScopeRefusal(source: SourceDraft, rows: readonly ScopedRow[]): ScopeRefusal | undefined {
  const { spaces, trees } = useClickupScopes();
  if (source.type !== 'clickup' || !isClickupChosen(source.clickup)) return undefined;
  return scopeRefusal({ id: source.id, name: source.name.trim(), team: source.clickup.team, scope: source.clickup.scope }, rows, spaces, trees);
}

type FieldsProps = ClickupPartProps & { rows: readonly ScopedRow[]; refusal?: ScopeRefusal; onLoadClickup(clickup: ClickupDraft): void };

/** The ClickUp workspace and scope, in the fields row where GitHub has its owner and project. A new workspace clears the scope and the List:
 * another team's ids mean nothing there. A new scope presets the List again (withScope). */
export function ClickupFields({ id, source, rows, refusal, onChange, onLoadClickup }: FieldsProps) {
  const store = useClickupScopes();
  const { team, scope } = source.clickup;
  // the names of the trigger and the List: the store reads each key once, so Settings' own reads cost nothing more
  // fresh on mount: a workspace connected or disconnected in Connections since Settings opened shows in the select
  useEffect(() => { void store.loadTeams(true); }, [store.loadTeams]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount and on a new team or Space only
  useEffect(() => {
    if (team !== '') void store.loadSpaces(team);
    if (team !== '' && scope.space !== '') void store.loadTree(team, scope.space);
  }, [team, scope.space]);
  const put = (clickup: ClickupDraft): void => { onChange({ clickup }); onLoadClickup(clickup); };
  return (
    <>
      <ClickupTeamSelect id={`${id}-cu-team`} value={team} anchor={settingAnchor('settings.source.clickup.team', source.id)} onPick={(next) => put({ ...EMPTY_CLICKUP, subtasks: source.clickup.subtasks, team: next })} />
      <ClickupScopeField
        id={id} clickup={source.clickup} taken={takenScopes(rows, source.id)} refusal={refusal} anchor={settingAnchor('settings.source.clickup.scope', source.id)}
        onPick={(entry) => put(withScope(source.clickup, entry, store.trees[treeKey(team, entry.path.space)] ?? []))}
      />
    </>
  );
}

/** Under the fields row: the team's or the row's read failure, and the nested refusal. */
export function ClickupFieldNotices({ id, source, refusal, onOpenList }: { id: string; source: SourceDraft; refusal?: ScopeRefusal; onOpenList(): void }) {
  const { rowErrors } = useClickupScopes();
  return <ClickupScopeNotices id={id} team={source.clickup.team} error={rowErrors[source.id]} refusal={refusal} onOpenConnections={onOpenList} />;
}

/** The connection line, as GitHub's; hidden while the team is not connected, where the notice above says so. */
export function ClickupConnection({ source, onOpenList }: { source: SourceDraft; onOpenList(): void }) {
  const team = useClickupScopes().teams?.find((c) => c.team === source.clickup.team);
  if (team?.state !== 'connected') return null;
  return (
    <p className="border-t pt-3 text-muted-foreground text-xs">
      {t('settings.source.clickup.connection', { workspace: team.teamName })}
      {' · '}
      <button type="button" className="text-review" onClick={onOpenList}>{t('settings.source.connection.change')}</button>
    </p>
  );
}

/** The clickup card: where new tasks go, subtasks as children, and the scope's columns, read-only, each with its status type. */
export function ClickupKeysGroup({ id, source, onChange }: ClickupPartProps) {
  const { columns } = useClickupScopes();
  const put = (patch: Partial<ClickupDraft>): void => onChange({ clickup: { ...source.clickup, ...patch } });
  return (
    <SettingsGroup title="settings.source.clickup.keys" hint="settings.source.clickup.keysHint" anchor={settingAnchor('settings.source.clickup.keys', source.id)}>
      {source.clickup.scope.space !== '' && <CreateListField id={id} clickup={source.clickup} anchor={settingAnchor('settings.source.clickup.createList', source.id)} onPick={(createList) => put({ createList })} />}
      <div id={settingAnchor('settings.source.clickup.subtasks', source.id)} className="flex items-center gap-3">
        <Switch id={`${id}-cu-subtasks`} checked={source.clickup.subtasks} onCheckedChange={(subtasks) => put({ subtasks })} />
        <div className="flex flex-col gap-0.5">
          <Label htmlFor={`${id}-cu-subtasks`}>{t('settings.source.clickup.subtasks')}</Label>
          <span className="text-muted-foreground text-xs">{t('settings.source.clickup.subtasksHint')}</span>
        </div>
      </div>
      <div id={settingAnchor('settings.source.clickup.columns', source.id)} className="flex flex-col gap-2 border-t pt-3">
        <span className="font-medium text-sm">{t('settings.source.clickup.columns')}</span>
        <div className="flex flex-wrap gap-1.5">
          {(columns[source.id] ?? []).map((c) => <Badge key={c.name} variant="secondary">{c.name}<span className="font-normal"> · {c.type}</span></Badge>)}
        </div>
        <span className="text-muted-foreground text-xs">{t('settings.source.clickup.columnsHint')}</span>
      </div>
    </SettingsGroup>
  );
}
