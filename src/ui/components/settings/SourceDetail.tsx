import { useId } from 'react';
import { CLICKUP_FIELD_LABELS, CLICKUP_KEY_LABELS, ClickupConnection, ClickupFieldNotices, ClickupFields, ClickupKeysGroup, useScopeRefusal } from '@/components/settings/ClickupSourceDetail';
import { JiraFields, JIRA_KEY_LABELS, JiraKeysGroup, JiraNotices } from '@/components/settings/JiraSourceDetail';
import { KeptOutGroup } from '@/components/settings/KeptOutGroup';
import { FilterRules } from '@/components/settings/FilterRules';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { TaskDefaults } from '@/components/settings/TaskDefaults';
import { TaskRules } from '@/components/settings/TaskRules';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { type JiraLoad, type JiraRowOptions, NO_JIRA_OPTIONS } from '@/hooks/use-jira-source-options';
import { type MessageKey, t } from '@/i18n';
import { TYPE_LABEL } from '@/lib/flow-sources';
import { switchAtStage } from '@/lib/settings-epics';
import type { ClickupDraft, ScopedRow, ScopeRefusal } from '@/lib/settings-clickup';
import type { FlowDraft, JiraDraft, SourceDraft, StageDraft } from '@/lib/settings-form';
import { contextEntries, named, type SettingEntry, settingAnchor } from '@/lib/settings-search';
import type { SourceTaskPropsDraft } from '@/lib/setup-source-task-props';
import { EPIC_FOLLOWS, EPICS_MODES, type EpicFollows, type EpicsMode, type FilterOptions, type GithubAuth, type ProjectSummary, type State } from '../../../types';

interface SourceDetailProps {
  source: SourceDraft; flows: readonly FlowDraft[]; stages: readonly StageDraft[]; // #670: the entry menu's flows; #30: what switchAt picks from, by stage draft id
  workspaces: string[]; githubProjects: ProjectSummary[]; needsToken: boolean; auth: GithubAuth;
  filterOptions?: FilterOptions; // #245: the source's real values, loaded with its columns
  onChange(patch: Partial<SourceDraft>): void; onRemove(): void; onLoadProjects(): void;
  /** Loads this row's columns; `number` when the project select passes its new value (the `source` prop still holds the one just left). */
  onLoadColumns(number?: string): void;
  jira?: JiraRowOptions; // #822: a jira row's projects, issue and link types and inline errors; undefined until a read answers
  columns?: string[]; // #822: the row's statuses, the done status select's choices
  onLoadJira(jira: JiraDraft, load: JiraLoad): void; // #822: a site or project pick's reads, with the draft just picked
  clickupRows?: readonly ScopedRow[]; // #1249: the ClickUp rows, for the nested refusal and the picker's tags
  onLoadClickup?(clickup: ClickupDraft): void; // #1249: a new team or scope's reads, with the draft just picked
  /** Back to the sources list, its Connections group (#524): the field row's "change" link. */
  onOpenList(): void;
  state?: State; // #1392: the live state, for the source's tasks kept out; absent in a component test
}

interface FieldsProps { id: string; source: SourceDraft; onChange(patch: Partial<SourceDraft>): void; onLoadColumns(number?: string): void }

const FIELD = 'flex flex-col gap-2'; // the design's label-over-control cell
const FOLLOWS_LABEL: Record<EpicFollows, MessageKey> = {
  behind: 'settings.epicFollows.behind', ahead: 'settings.epicFollows.ahead', aheadThenBehind: 'settings.epicFollows.aheadThenBehind',
};
const HINT = 'pb-2.5 text-muted-foreground text-xs'; // the design's 12/16 muted hint, 10px under to sit at the select's middle
const EPICS_LABEL: Record<EpicsMode, MessageKey> = { run: 'settings.epics.run', show: 'settings.epics.show' };

function GithubFields({ id, source, githubProjects, needsToken, onChange, onLoadProjects, onLoadColumns }: FieldsProps & Pick<SourceDetailProps, 'githubProjects' | 'needsToken' | 'onLoadProjects'>) {
  return (
    <>
      <div id={settingAnchor('settings.owner', source.id)} className={FIELD}>
        <Label htmlFor={`${id}-owner`}>{t('settings.owner')}</Label>
        <div className="flex gap-2">
          <Input id={`${id}-owner`} className="flex-1" defaultValue={source.owner} onChange={(e) => onChange({ owner: e.target.value })} />
          <Button type="button" variant="outline" disabled={needsToken} onClick={onLoadProjects}>{t('settings.load')}</Button>
        </div>
      </div>
      <div id={settingAnchor('settings.project', source.id)} className={FIELD}>
        <Label htmlFor={`${id}-project`}>{t('settings.project')}</Label>
        <Select value={source.number} disabled={needsToken} onValueChange={(v) => { onChange({ number: v }); onLoadColumns(v); }}>
          <SelectTrigger id={`${id}-project`} className="w-full"><SelectValue placeholder={t('settings.projectPlaceholder')} /></SelectTrigger>
          <SelectContent>
            {githubProjects.map((p) => <SelectItem key={p.number} value={String(p.number)}>{`#${p.number} ${p.title}`}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </>
  );
}

/** qualificar o id: the switch beside its label and hint; its prefix, when on, beside them on the same row (#524). */
function QualifyRow({ id, source, onChange }: Omit<FieldsProps, 'onLoadColumns'>) {
  return (
    <div id={settingAnchor('settings.sources.qualifyId', source.id)} className="flex flex-wrap items-center gap-3">
      <Switch id={`${id}-qualify`} checked={source.qualifyId} onCheckedChange={(qualifyId) => onChange({ qualifyId })} />
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={`${id}-qualify`}>{t('settings.sources.qualifyId')}</Label>
        <span className="text-muted-foreground text-xs">{t('settings.sources.qualifyId.hint')}</span>
      </div>
      {source.qualifyId && (
        <div id={settingAnchor('settings.sources.prefix', source.id)} className="ml-auto flex items-center gap-2">
          <Label htmlFor={`${id}-prefix`}>{t('settings.sources.prefix')}</Label>
          <Input id={`${id}-prefix`} className="w-40" defaultValue={source.prefix} onChange={(e) => onChange({ prefix: e.target.value })} />
        </div>
      )}
    </div>
  );
}

const NONE = '__none__'; // Radix Select rejects value=""; '' (no repository) travels as this
// #846: the repository a task created in this source becomes an issue of: the Project's linked ones, the saved one kept while they load
function RepositoryRow({ id, source, linked, onChange }: { id: string; source: SourceDraft; linked: string[]; onChange(patch: Partial<SourceDraft>): void }) {
  const choices = [...new Set([...(source.repository === '' ? [] : [source.repository]), ...linked])];
  return (
    <div className="grid grid-cols-[320px_minmax(0,1fr)] items-end gap-3 border-t pt-3">
      <div id={settingAnchor('settings.source.repository', source.id)} className={FIELD}>
        <Label htmlFor={`${id}-repository`}>{t('settings.source.repository')}</Label>
        <Select value={source.repository || NONE} onValueChange={(v) => onChange({ repository: v === NONE ? '' : v })}>
          <SelectTrigger id={`${id}-repository`} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t('settings.source.repository.none')}</SelectItem>
            {choices.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <p className="pb-2.5 text-muted-foreground text-xs">{t('settings.source.repository.hint')}</p>
    </div>
  );
}

type FieldsGroupProps = Pick<SourceDetailProps, 'source' | 'githubProjects' | 'needsToken' | 'auth' | 'filterOptions' | 'onChange' | 'onLoadProjects' | 'onLoadColumns' | 'onLoadJira' | 'onOpenList'> & { id: string; options: JiraRowOptions; rows: readonly ScopedRow[]; refusal?: ScopeRefusal; onLoadClickup(clickup: ClickupDraft): void };

/** name, type, then the type's own fields, side by side in the design's one grid row (#524); GitHub ends on the connection line. */
function FieldsGroup({ id, source, options, githubProjects, needsToken, auth, filterOptions, onChange, onLoadProjects, onLoadColumns, onLoadJira, onOpenList, rows, refusal, onLoadClickup }: FieldsGroupProps) {
  const isJira = source.type === 'jira'; // #1249: a ClickUp source's own fields are ClickupSourceDetail's
  return (
    <SettingsGroup title="settings.source.fields" anchor={settingAnchor('settings.source.fields', source.id)}>
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))_minmax(0,1.4fr)_minmax(0,1fr)] items-end gap-3">
        <div id={settingAnchor('settings.sources.name', source.id)} className={FIELD}>
          <Label htmlFor={`${id}-name`}>{t('settings.sources.name')}</Label>
          <Input id={`${id}-name`} defaultValue={source.name} onChange={(e) => onChange({ name: e.target.value })} />
        </div>
        <div id={settingAnchor('settings.sourceType', source.id)} className={FIELD}>
          <Label htmlFor={`${id}-type`}>{t('settings.sourceType')}</Label>
          {/* read-only (#514): a source keeps the type it was added with */}
          <Input id={`${id}-type`} disabled value={t(TYPE_LABEL[source.type])} />
        </div>
        {source.type === 'github' && <GithubFields id={id} source={source} githubProjects={githubProjects} needsToken={needsToken} onChange={onChange} onLoadProjects={onLoadProjects} onLoadColumns={onLoadColumns} />}
        {isJira && <JiraFields id={id} source={source} options={options} onChange={onChange} onLoadJira={onLoadJira} />}
        {source.type === 'clickup' && <ClickupFields id={id} source={source} rows={rows} refusal={refusal} onChange={onChange} onLoadClickup={onLoadClickup} />}
      </div>
      {isJira && <JiraNotices options={options} onOpenList={onOpenList} />}
      {source.type === 'clickup' && <ClickupFieldNotices id={id} source={source} refusal={refusal} onOpenList={onOpenList} />}
      <QualifyRow id={id} source={source} onChange={onChange} />
      {source.type === 'github' && <RepositoryRow id={id} source={source} linked={filterOptions?.linkedRepositories ?? []} onChange={onChange} />}
      {source.type === 'github' && (
        <p className="border-t pt-3 text-muted-foreground text-xs">
          {t('settings.source.connection', { auth: t(auth === 'api' ? 'settings.auth.api' : 'settings.auth.cli') })}
          {' · '}
          <button type="button" className="text-review" onClick={onOpenList}>{t('settings.source.connection.change')}</button>
        </p>
      )}
      {source.type === 'clickup' && <ClickupConnection source={source} onOpenList={onOpenList} />}
    </SettingsGroup>
  );
}

type EpicsProps = Pick<SourceDetailProps, 'source' | 'stages' | 'onChange'> & { id: string };

/** The epic follows and switches at (#30, tree handoff §1): switches at only with aheadThenBehind, its column otherwise taken by the hint; both
 * off at 50% under run, where the hint says why. hide leaves them on. */
function FollowsRow({ id, source, stages, onChange }: EpicsProps) {
  const off = source.epics === 'run';
  const switching = source.epicFollows === 'aheadThenBehind';
  const at = switchAtStage(source.switchAt, stages);
  const hint = off ? t('settings.epicFollows.ignored') : t('settings.switchAt.hint', { stage: at?.name.trim() ?? '', last: stages.at(-1)?.name.trim() ?? '' });
  return (
    <div className={`grid ${switching ? 'grid-cols-[320px_10rem_minmax(0,1fr)]' : 'grid-cols-[320px_minmax(0,1fr)]'} items-end gap-3`}>
      <div id={settingAnchor('settings.epicFollows', source.id)} className={`${FIELD} group`} data-disabled={off}>
        <Label htmlFor={`${id}-follows`}>{t('settings.epicFollows')}</Label>
        <Select value={source.epicFollows} disabled={off} onValueChange={(v) => onChange({ epicFollows: v as EpicFollows })}>
          <SelectTrigger id={`${id}-follows`} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            {EPIC_FOLLOWS.map((f) => <SelectItem key={f} value={f}>{t(FOLLOWS_LABEL[f])}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {switching && (
        <div id={settingAnchor('settings.switchAt', source.id)} className={`${FIELD} group`} data-disabled={off}>
          <Label htmlFor={`${id}-switch`}>{t('settings.switchAt')}</Label>
          <Select value={at?.id ?? ''} disabled={off} onValueChange={(switchAt) => onChange({ switchAt })}>
            <SelectTrigger id={`${id}-switch`} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {stages.map((s) => <SelectItem key={s.id} value={s.id}>{s.name.trim()}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}
      <p className={HINT}>{hint}</p>
    </div>
  );
}

/** #856: the one stage action an epic may run, its last stage's delete activity; off at 50% under run, as the rows above. */
function DeleteActivityRow({ id, source, onChange }: Omit<EpicsProps, 'stages'>) {
  const off = source.epics === 'run';
  return (
    <div id={settingAnchor('settings.epicDeleteActivity', source.id)} className="group flex items-center gap-3" data-disabled={off}>
      <Switch id={`${id}-epic-delete`} checked={source.epicDeleteActivity} disabled={off} onCheckedChange={(epicDeleteActivity) => onChange({ epicDeleteActivity })} />
      <Label htmlFor={`${id}-epic-delete`}>{t('settings.epicDeleteActivity')}</Label>
    </div>
  );
}

// The note under the epics block, for the types that have one (#30, #822); a ClickUp source has none
const EPICS_HINT: Partial<Record<SourceDraft['type'], MessageKey>> = { github: 'settings.source.epicsHint', jira: 'settings.source.jira.epicsHint' };

/** The epics block (#30, handoff árvore §1): a border on top, rows 12px apart; the mode and its hint, what the epic's stage follows, the note. */
function EpicsBlock({ id, source, stages, onChange }: EpicsProps) {
  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      <div className="grid grid-cols-[320px_minmax(0,1fr)] items-end gap-3">
        <div id={settingAnchor('settings.epics', source.id)} className={FIELD}>
          <Label htmlFor={`${id}-epics`}>{t('settings.epics')}</Label>
          <Select value={source.epics} onValueChange={(v) => onChange({ epics: v as EpicsMode })}>
            <SelectTrigger id={`${id}-epics`} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {EPICS_MODES.map((mode) => <SelectItem key={mode} value={mode}>{t(EPICS_LABEL[mode])}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <p className={HINT}>{t('settings.epics.hint')}</p>
      </div>
      <FollowsRow id={id} source={source} stages={stages} onChange={onChange} />
      {source.type === 'github' && <DeleteActivityRow id={id} source={source} onChange={onChange} />}
      {EPICS_HINT[source.type] !== undefined && <p className="text-muted-foreground text-xs">{t(EPICS_HINT[source.type] as MessageKey)}</p>}
    </div>
  );
}

type FilterGroupProps = Pick<SourceDetailProps, 'source' | 'stages' | 'filterOptions' | 'onChange'> & { id: string };

/** The task filter, then the source's epics block under it, as the design has it (#524, #30). */
function FilterGroup({ id, source, stages, filterOptions, onChange }: FilterGroupProps) {
  return (
    <SettingsGroup title="settings.source.filter" hint="settings.source.filterHint" anchor={settingAnchor('settings.source.filter', source.id)}>
      <FilterRules inSettings type={source.type} rules={source.filter} options={filterOptions} onChange={(filter) => onChange({ filter })} />
      <EpicsBlock id={id} source={source} stages={stages} onChange={onChange} />
    </SettingsGroup>
  );
}

type TaskPropsGroupProps = Pick<SourceDetailProps, 'source' | 'flows' | 'stages' | 'workspaces' | 'onChange'> & { id: string };

/** What the source sets on each task it lists, on entry (#688): the defaults, then the rules that replace them when they match. The mode of
 * each property is derived from the rules, never chosen. */
function TaskPropsGroup({ id, source, flows, stages, workspaces, onChange }: TaskPropsGroupProps) {
  const scope = { flows, stages };
  const put = (taskProps: SourceTaskPropsDraft): void => onChange({ taskProps });
  return (
    <SettingsGroup title="settings.taskProps.title" hint="settings.taskProps.hint" flush anchor={settingAnchor('settings.taskProps.title', source.id)}>
      <div className="flex flex-col gap-5 p-5">
        <TaskDefaults id={`${id}-defaults`} scope={scope} draft={source.taskProps} workspaces={workspaces} onChange={put} />
        <TaskRules scope={scope} draft={source.taskProps} workspaces={workspaces} fieldHint={source.type === 'clickup' ? 'settings.taskProps.clickupFieldHint' : undefined} onChange={put} />
      </div>
    </SettingsGroup>
  );
}

/** One source's detail page, Settings › fluxo › sources › <source> (#514, #524): its fields, a Jira source's keys (#822), its task filter and epics
 * block (#30), and its task properties group (#688), each its own SettingsGroup. The page around it supplies the column and the breadcrumb, so this
 * returns a fragment. */
export function SourceDetail({ source, flows, stages, workspaces, githubProjects, needsToken, auth, filterOptions, jira, columns, onChange, onRemove, onLoadProjects, onLoadColumns, onLoadJira, onOpenList, clickupRows = [], onLoadClickup = () => undefined, state }: SourceDetailProps) {
  const id = useId();
  const options = jira ?? NO_JIRA_OPTIONS;
  const refusal = useScopeRefusal(source, clickupRows);
  return (
    <>
      <FieldsGroup id={id} source={source} options={options} githubProjects={githubProjects} needsToken={needsToken} auth={auth} filterOptions={filterOptions} onChange={onChange} onLoadProjects={onLoadProjects} onLoadColumns={onLoadColumns} onLoadJira={onLoadJira} onOpenList={onOpenList} rows={clickupRows} refusal={refusal} onLoadClickup={onLoadClickup} />
      {source.type === 'jira' && <JiraKeysGroup id={id} source={source} options={options} columns={columns ?? []} onChange={onChange} />}
      {source.type === 'clickup' && <ClickupKeysGroup id={id} source={source} onChange={onChange} />}
      <FilterGroup id={id} source={source} stages={stages} filterOptions={filterOptions} onChange={onChange} />
      <TaskPropsGroup id={id} source={source} flows={flows} stages={stages} workspaces={workspaces} onChange={onChange} />
      <KeptOutGroup source={source} state={state} />
      <Button type="button" variant="outline" className="self-start text-destructive" onClick={onRemove}>{t('settings.sources.remove')}</Button>
    </>
  );
}

/** A source's entries of the Settings search (#689): itself, then its fields under the conditions the detail renders them. */
export function sourceEntries(source: SourceDraft): SettingEntry[] {
  const view = { section: 'flow', source: source.id } as const;
  const path = ['settings.section.flow', 'settings.sources', named(source.name, 'settings.source.unnamed')] as const;
  const github = source.type === 'github';
  const jira = source.type === 'jira';
  const clickup = source.type === 'clickup';
  const labels: readonly MessageKey[] = [
    'settings.source.fields', 'settings.sources.name', 'settings.sourceType',
    ...(github ? (['settings.owner', 'settings.project', 'settings.source.repository'] as const) : []),
    ...(jira ? (['settings.source.jira.site', 'settings.source.jira.project'] as const) : []),
    ...(clickup ? CLICKUP_FIELD_LABELS : []),
    'settings.sources.qualifyId',
    ...(source.qualifyId ? (['settings.sources.prefix'] as const) : []),
    ...(jira ? JIRA_KEY_LABELS : []),
    ...(clickup ? CLICKUP_KEY_LABELS : []),
    'settings.source.filter', 'settings.epics', 'settings.epicFollows',
    ...(github ? (['settings.epicDeleteActivity'] as const) : []),
    ...(source.epicFollows === 'aheadThenBehind' ? (['settings.switchAt'] as const) : []),
    'settings.taskProps.title',
    ...(source.savedName === '' ? [] : (['settings.source.keptOut'] as const)), // #1392: the card a saved source has
  ];
  return [{ label: path[2], path: path.slice(0, 2), view, anchor: settingAnchor('settings.source.fields', source.id) }, ...contextEntries(labels, view, path, source.id)];
}
