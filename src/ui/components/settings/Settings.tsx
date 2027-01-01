import { ArrowLeftIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/lib/toast';
import { Confirm } from '@/components/Confirm';
import { SectionContent, settingsEntries } from '@/components/settings/SectionContent';
import type { TransitionFocus } from '@/components/settings/StageEditor';
import { ProposalBar } from '@/components/settings/ProposalBar';
import { SettingsFooter } from '@/components/settings/SettingsFooter';
import { SettingsNav } from '@/components/settings/SettingsNav';
import type { ToursProps } from '@/components/settings/ToursGroup';
import { Button } from '@/components/ui/button';
import { ClickupScopesContext, useClickupScopesStore } from '@/hooks/use-clickup-scopes';
import { type JiraLoad, useJiraSourceOptions } from '@/hooks/use-jira-source-options';
import { useAppliedSettings } from '@/hooks/use-applied-settings';
import { useCreatedWorkspaces } from '@/hooks/use-created-workspaces';
import { useProposalReview } from '@/hooks/use-proposal-review';
import { useProtocol } from '@/hooks/use-protocol';
import { useVariableForms } from '@/hooks/use-variable-forms';
import { useVariables } from '@/hooks/use-variables';
import { t } from '@/i18n';
import { getJson, postJson } from '@/lib/api';
import type { NewSource } from '@/lib/flow-sources';
import { WorkspaceColorsContext } from '@/lib/workspace-color';
import { withMemoryCap } from '@/lib/memory-cap';
import { offerAfterSave } from '@/lib/proposals';
import { columnNames, isClickupChosen, isClickupColumns, nestedProblem } from '@/lib/settings-clickup';
import { holdSettings } from '@/lib/open-workspace';
import { landOn } from '@/lib/settings-jump';
import { type SettingEntry, settingAnchor } from '@/lib/settings-search';
import { isFormSection, SETTINGS_SECTIONS, type SettingsView, unsavedKeys } from '@/lib/settings-sections';
import { type SourceDraft, sourceColumnsUrl, draftFrom, filterOptionsUrl, projectsUrl, toSettingsBody, validateSettings, type SettingsDraft, type WorkspaceDraft, withFolder } from '@/lib/settings-form';
import { isPlaceHeld } from '@/lib/workspace-row';
import { deletionMessage, deletionMoves, flowTaskCount, type StageMove } from '@/lib/settings-stages';
import { LeaveSettingsContext, OpenSettingsContext } from '@/lib/open-settings';
import { isRecording } from '@/lib/shortcut-bindings';
import { SETTINGS_CHROME } from '@/lib/window-chrome';
import type { FilterOptions, GithubAuthStatus, ProjectSummary, SettingsInfo, SettingsResult, State } from '../../../types';

interface SettingsProps { info: SettingsInfo; state?: State; newSource?: NewSource; view?: SettingsView; tours?: ToursProps; onSaved(result: SettingsResult, added: readonly string[], proposal?: string /* #1411: the workspace whose proposal page it was made from */): Promise<void>; onCancel?(): void }

const without = <T,>(record: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

const AUTH_POLL_MS = 2000; // the login runs on the server; the page asks while a flow is pending (the settings screen has no SSE)

// opening names a source by its saved name (a source's configurar, redesign 09); the view holds its row id
function viewOf(opening: SettingsView | undefined, sources: readonly SourceDraft[]): SettingsView {
  const source = opening?.source === undefined ? undefined : sources.find((b) => b.savedName === opening.source)?.id;
  return { section: opening?.section ?? 'workspaces', source, ...(opening?.language ? { language: opening.language } : {}), ...(opening?.machine ? { machine: opening.machine } : {}), ...(opening?.newFlow ? { newFlow: true as const } : {}), ...(source !== undefined && opening?.keptOut ? { keptOut: true as const } : {}), ...(opening?.proposal === undefined ? {} : { proposal: opening.proposal }), ...(opening?.workspace === undefined ? {} : { workspace: opening.workspace }) };
}

// The card a view asks for: a source's tasks kept out (#1392), by the row id viewOf put in it, or a saved workspace's (#1410); undefined for any other view
function cardAnchor({ source, keptOut, workspace }: SettingsView, rows: readonly WorkspaceDraft[]): string | undefined {
  if (keptOut && source !== undefined) return settingAnchor('settings.source.keptOut', source);
  const row = workspace === undefined ? undefined : rows.find((w) => w.savedName === workspace);
  return row && settingAnchor('settings.workspaces', row.id);
}

export function Settings({ info, state, newSource, view: opening, tours: givenTours, onSaved, onCancel }: SettingsProps) {
  // saved vs draft (#510): saved is what a Cancel reverts to and a Save compares against; a later `info` prop resyncs both.
  const [saved, setSaved] = useState(() => draftFrom(info));
  // newSource (#514): a source added from the header's dialog before Settings ever opened; the page starts on it, unsaved.
  const [draft, setDraft] = useState(() => withFolder(newSource ? { ...saved, sources: [...saved.sources, newSource.source] } : saved, opening?.folder));
  const [view, setView] = useState<SettingsView>(() => (newSource ? { section: 'flow', source: newSource.source.id } : viewOf(opening, saved.sources)));
  const [saveError, setSaveError] = useState<string | undefined>(); // #739: shown in the footer, which stays in view; `error` is for the section's own actions
  const [focus, setFocus] = useState<TransitionFocus | undefined>(); // #918: the transition a refused save selects on the chart
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | undefined>(info.configured ? undefined : info.error);
  const [githubProjects, setGithubProjects] = useState<Record<string, ProjectSummary[]>>(() => (newSource ? { [newSource.source.id]: newSource.projects } : {})); // per source row (#180)
  const [options, setOptions] = useState<Record<string, string[]>>({});
  const [filterOptions, setFilterOptions] = useState<Record<string, FilterOptions>>({}); // per github row (#245), loaded with its columns
  const [saving, setSaving] = useState(false);
  const [github, setGithub] = useState<GithubAuthStatus>();
  const [confirm, setConfirm] = useState<'revert' | 'leave' | 'replay' | 'save' | undefined>();
  const [moves, setMoves] = useState<StageMove[] | undefined>(); // #861: where a save's deleted stages send their tasks, asked before the save
  const hasGithub = draft.sources.some((b) => b.type === 'github');
  const source = view.section === 'flow' ? draft.sources.find((b) => b.id === view.source) : undefined; // a removed or reverted row reads as the list
  const pageRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<{ anchor: string; n: number } | undefined>(() => { // #689: the setting a pick lands on; n lands again on the same one
    const anchor = cardAnchor(view, draft.workspaces); // #1392: Settings opened on a card
    return anchor === undefined ? undefined : { anchor, n: 0 };
  });
  const scroller = useRef<HTMLDivElement>(null);
  const land = (anchor: string): void => setJump((j) => ({ anchor, n: (j?.n ?? 0) + 1 }));
  function pickEntry(entry: SettingEntry): void {
    setView(entry.view);
    land(entry.anchor);
  }
  // #689: one frame after the pick renders: a stage's selection (StageEditor's effect) lands one render after the view
  useEffect(() => {
    if (jump === undefined) return undefined;
    const frame = requestAnimationFrame(() => landOn(jump.anchor, scroller.current));
    return () => cancelAnimationFrame(frame);
  }, [jump]);

  function applyEdit(patch: Partial<SettingsDraft>): void {
    setDraft((d) => ({ ...d, ...patch }));
    setSaveError(undefined); // the message was about the draft before this edit
    setFocus(undefined);
  }

  // #115: the memory dialog wrote a workspace's total limit to hive.config.json at once. The baseline takes it with the draft, so the footer
  // reports no change and a later save sends it instead of undoing it
  function capSaved(workspace: string, cap: number): void {
    setSaved((s) => withMemoryCap(s, workspace, cap));
    setDraft((d) => withMemoryCap(d, workspace, cap));
  }

  const isJoining = useCreatedWorkspaces((to) => { setSaved(to); setDraft(to); }); // #1400

  const protocol = useProtocol(view.section === 'mcp'); // #1262: here, so a passage being written survives another section
  const variables = useVariables(view.section === 'variables'); // #1262: here for the same reason
  const forms = useVariableForms(variables, opening?.variable, opening?.from);
  const applied = useAppliedSettings({ saved, draft }, (next) => { setSaved(next.saved); setDraft(next.draft); }, variables.reload); // #1411
  // #1262: a passage's variable, from inside the page: the section changes, and each section's own unsaved text stays
  const openWithin = (next: SettingsView): void => {
    setView(next);
    if (next.variable !== undefined) forms.show(next.variable);
    const anchor = cardAnchor(next, draft.workspaces);
    if (anchor !== undefined) land(anchor); // #1392
  };
  // #1411: a workspace a save renamed or removed has no page, and its view reads as the list
  const proposal = info.config?.comb.workspaces.some((w) => w.name === view.proposal) ? view.proposal : undefined;
  const review = useProposalReview(proposal, applied, (workspace) => openWithin({ section: 'workspaces', workspace }));
  // #1342: a toast's or a notice's link pressed with the page already open asks for another view, by a new object; the draft stays
  const opened = useRef(opening);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another view moves the page, never a render or an edit
  useEffect(() => {
    if (opening === undefined || opened.current === opening) return;
    opened.current = opening;
    if (opening.folder !== undefined) setDraft((d) => withFolder(d, opening.folder)); // #1400
    openWithin({ ...viewOf(opening, saved.sources), ...(opening.variable === undefined ? {} : { variable: opening.variable }) });
  }, [opening]);
  const isWriting = Object.keys(protocol.drafts).length > 0 || forms.isWriting;
  const changed = unsavedKeys(saved, draft);
  // #1400: whether closing the page for a workspace just created would lose something
  const hasUnsaved = useRef(false);
  hasUnsaved.current = changed.length > 0 || isWriting || saving;
  useEffect(() => holdSettings(() => hasUnsaved.current), []);
  const offered = info.configured ? SETTINGS_SECTIONS : SETTINGS_SECTIONS.filter(isFormSection); // the others act on a live Hive (#181, #1262)
  // #937: the replay leaves Settings, so it asks before dropping edits, as leaving does; the card's restart refuses
  const tours = givenTours && { ...givenTours, hasUnsaved: changed.length > 0 || isWriting, onReplay: () => (changed.length > 0 || isWriting ? setConfirm('replay') : givenTours.onReplay()) };
  const entries = settingsEntries(draft, offered, info.agents, tours, variables.read?.definitions.map((v) => v.name));

  // Esc, ← back and Cancel all route here: no change leaves (or reverts) at once, a change asks first. then (#1410): what follows once the page
  // is left; the next request replaces it, so a question backed out of leaves nothing behind
  const afterLeave = useRef<(() => void) | undefined>(undefined);
  function leave(): void {
    onCancel?.();
    afterLeave.current?.();
  }
  function requestLeave(then?: () => void): void {
    if (!onCancel) return;
    afterLeave.current = then;
    if (changed.length > 0 || isWriting) { setConfirm('leave'); return; }
    leave();
  }

  function discard(): void {
    if (confirm === 'leave') leave();
    else if (confirm === 'replay') givenTours?.onReplay();
    else if (confirm === 'save') void save(false, true);
    else {
      setDraft(saved);
      setRevision((r) => r + 1); // remounts the uncontrolled fields with the saved values
      setView(({ newFlow: _newFlow, ...rest }) => rest); // #368: or that remount opens the template dialog again
    }
    setConfirm(undefined);
    setSaveError(undefined);
    setFocus(undefined);
  }

  // The lazy useState initializers above already drafted this `info`; resyncing here too would hand every source and stage row a
  // second, different generated id before the mount effect below reads them (#180) — resync only on a later `info` prop change.
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) { const next = draftFrom(info); setSaved(next); setDraft(next); }
    mounted.current = true;
  }, [info]);

  const jira = useJiraSourceOptions();
  const clickup = useClickupScopesStore();

  // #245: a failure shows its message like a columns failure and leaves the rules as they are: the picker still takes typed values.
  // #822: a Jira row passes its project guard, so an answer or failure a newer pick or a site change overtook lands nowhere.
  const loadFilterOptions = useCallback(async (current: SettingsDraft, row: SourceDraft, isCurrent: () => boolean = () => true) => {
    const url = filterOptionsUrl(current, row);
    if (!url) return;
    try {
      const listed = await getJson<FilterOptions>(url);
      if (isCurrent()) setFilterOptions((o) => ({ ...o, [row.id]: listed }));
    } catch (err) {
      if (!isCurrent()) return;
      if (row.type === 'jira') jira.fail(row.id, 'project', err);
      else if (row.type === 'clickup') clickup.failRow(row.id, err); // #1249: inline under its scope, never the page's error
      else setError((err as Error).message);
    }
  }, [jira.fail, clickup.failRow]);

  const loadColumns = useCallback(async (current: SettingsDraft, row: SourceDraft, isCurrent: () => boolean = () => true) => {
    void loadFilterOptions(current, row, isCurrent); // in parallel, and sent first: a row's options come with its columns (#245)
    const url = sourceColumnsUrl(current, row);
    if (!url) return;
    try {
      const listed = await getJson<unknown>(url);
      if (!isCurrent()) return;
      if (row.type === 'clickup' && isClickupColumns(listed)) clickup.setColumns(row.id, listed); // #1249: the clickup card shows their types
      setOptions((o) => ({ ...o, [row.id]: columnNames(listed) }));
    } catch (err) {
      if (!isCurrent()) return;
      if (row.type === 'jira') jira.fail(row.id, 'project', err);
      else if (row.type === 'clickup') clickup.failRow(row.id, err);
      else setError((err as Error).message);
    }
  }, [loadFilterOptions, jira.fail, clickup.setColumns, clickup.failRow]);

  // #822: the site select reads the projects; the project select the columns and filter options (loadColumns) and the issue and link types.
  // A new site also drops the old project's statuses and filter options.
  const loadJira = useCallback((current: SettingsDraft, row: SourceDraft, load: JiraLoad) => {
    if (load === 'site') {
      void jira.loadSite(row);
      setOptions((o) => without(o, row.id));
      setFilterOptions((o) => without(o, row.id));
      return;
    }
    void jira.loadProject(row);
    void loadColumns(current, row, jira.projectGuard(row.id)); // the guard is taken after loadProject has counted this read
  }, [jira.loadSite, jira.loadProject, jira.projectGuard, loadColumns]);
  const loadJiraRow = (row: SourceDraft): void => { loadJira(draft, row, 'site'); loadJira(draft, row, 'project'); };

  // #1249: a ClickUp row's names (its team's Spaces, its Space's tree) for the summary and the detail, then its columns and filter options. A row
  // left without a scope (a new team) drops the old scope's; the guard drops a read a newer pick overtook.
  const loadClickupRow = useCallback((row: SourceDraft): void => {
    void clickup.loadTeams();
    const { team, scope } = row.clickup;
    if (team !== '') void clickup.loadSpaces(team);
    if (!isClickupChosen(row.clickup)) {
      clickup.guard(row.id); // a columns read the old scope started no longer lands
      clickup.clearRow(row.id);
      setOptions((o) => without(o, row.id)); setFilterOptions((o) => without(o, row.id));
      return;
    }
    void clickup.loadTree(team, scope.space);
    void loadColumns(draft, row, clickup.guard(row.id));
  }, [draft, clickup, loadColumns]);

  const loadProjects = useCallback(async (row: SourceDraft) => {
    if (row.type === 'jira') { loadJira(draft, row, 'site'); return; }
    if (row.type === 'clickup') { loadClickupRow(row); return; }
    const url = projectsUrl(draft.auth, row);
    if (!url) { setError(t('settings.error.owner')); return; }
    const owner = row.owner.trim();
    setError(undefined);
    try {
      const list = await getJson<ProjectSummary[]>(url);
      setGithubProjects((p) => ({ ...p, [row.id]: list }));
      if (list.length === 0) { setError(t('settings.error.noProjects', { owner })); return; }
      const number = list.some((p) => String(p.number) === row.number) ? row.number : String(list[0].number);
      setDraft((d) => ({ ...d, sources: d.sources.map((b) => (b.id === row.id ? { ...b, number } : b)) }));
      await loadColumns(draft, { ...row, number });
    } catch (err) { setError((err as Error).message); }
  }, [draft, loadColumns, loadJira, loadClickupRow]);

  // A source just added through sources › + source (#514): its projects rode along with the dialog, so only its columns are missing.
  function addSource({ source: row, projects }: NewSource): void {
    setDraft((d) => ({ ...d, sources: [...d.sources, row] }));
    setGithubProjects((p) => ({ ...p, [row.id]: projects }));
    setView({ section: 'flow', source: row.id });
    if (row.type === 'jira') loadJiraRow(row); else if (row.type === 'clickup') loadClickupRow(row); else void loadColumns(draft, row);
  }

  const refreshGithub = useCallback(async () => {
    try { setGithub(await getJson<GithubAuthStatus>('/settings/github/auth')); }
    catch (err) { setError((err as Error).message); }
  }, []);

  useEffect(() => {
    if (hasGithub && draft.auth === 'api') void refreshGithub();
  }, [hasGithub, draft.auth, refreshGithub]);

  useEffect(() => {
    if (!github?.pending) return;
    const id = setInterval(() => void refreshGithub(), AUTH_POLL_MS);
    return () => clearInterval(id);
  }, [github?.pending, refreshGithub]);

  async function connect(): Promise<void> {
    setError(undefined);
    try { await postJson('/settings/github/login'); await refreshGithub(); }
    catch (err) { setError((err as Error).message); }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on mount only, like the imperative openSetup() did
  useEffect(() => {
    if (draft.auth === 'cli') for (const row of draft.sources) if (row.type === 'github') void loadProjects(row); // api without a token lists nothing: the user connects first
    for (const row of draft.sources) if (row.type === 'jira') loadJiraRow(row); // a Jira row reads whatever the GitHub transport is
    for (const row of draft.sources) if (row.type === 'clickup') loadClickupRow(row); // #1249
  }, []);

  async function save(confirmed = false, isDropping = false): Promise<void> {
    if (isJoining || applied.isWaiting) return; // #1400, #1411: a confirm opened before the wait gets past the footer's hold
    const problem = validateSettings(draft);
    if (problem) {
      setSaveError(problem.message);
      const { transition, stage, setting } = problem;
      setView({ section: problem.section, ...(stage === undefined ? {} : { stage }) }); // #482: a stage's problem selects it
      if (stage !== undefined) setJump((j) => ({ anchor: settingAnchor(setting ?? 'settings.stages.agent', stage), n: (j?.n ?? 0) + 1 }));
      if (transition !== undefined) setFocus((f) => ({ transition, n: (f?.n ?? 0) + 1 })); // a new n re-selects it after the user moved away
      return;
    }
    // #1262: a save closes the page, and with it a text that has its own save
    if (isWriting && !isDropping) { setConfirm('save'); return; }
    const body = toSettingsBody(draft);
    // #861: a deleted stage holding tasks asks first, naming how many go where; Cancel keeps the form as it is
    const pending = confirmed ? [] : deletionMoves(draft.stages, info.config?.comb.flows ?? [], body.flows ?? [], state?.tasks ?? []);
    if (pending.length > 0) { setMoves(pending); return; }
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = await postJson<SettingsResult>('/settings', body);
      // the viewer re-reads the menu bar settings now (#198); the save already went through, so a failure here is only a toast
      void window.hive?.settingsChanged().catch((err: Error) => toast.error(err.message));
      offerAfterSave(draft.workspaces); // #1410: before onSaved, which may show the page again on the offer
      await onSaved(result, draft.workspaces.flatMap((w) => (w.savedName === '' ? [w.name.trim()] : [])), review.isShown ? proposal : undefined);
    }
    catch (err) { setSaveError((err as Error).message); }
    finally { setSaving(false); }
  }

  // Esc leaves like ← back (#294). A recording key field takes it to cancel the recording (#449, #481), and an open select or the confirm owns its own
  // Escape: their focus is in a portal outside the page. No dependency list on purpose: it re-binds each render, so requestLeave always
  // sees the current `changed`.
  useEffect(() => {
    if (!onCancel) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || isRecording(e.target)) return;
      const target = e.target as Node;
      if (target !== document.body && !pageRef.current?.contains(target)) return;
      requestLeave();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // The squares Settings draws (bases, stage commands, scope pickers, memory dialog) show the draft's colour, a row not saved yet included;
  // Settings also renders before any dashboard on a first run.
  // An unnamed or duplicate name maps to one key, harmlessly: the save refuses both, and an unnamed row draws no square by name
  const colors = useMemo(() => Object.fromEntries(draft.workspaces.map((w) => [w.name.trim(), w.color])), [draft.workspaces]);
  // data-settings-page: the page holds the window as a dialog does, so the shortcut map's key leaves it alone (#639)
  return (
    <WorkspaceColorsContext.Provider value={colors}>
    <ClickupScopesContext.Provider value={clickup}>
    <div ref={pageRef} data-settings-page="" className="fixed inset-0 z-40 flex flex-col bg-background text-foreground">
      <header className={`flex shrink-0 items-center gap-3 border-b pr-6 ${SETTINGS_CHROME}`}>
        {onCancel && <Button type="button" variant="ghost" size="sm" className="[-webkit-app-region:no-drag]" disabled={saving} onClick={() => requestLeave()}><ArrowLeftIcon />{opening?.from?.template ?? t('settings.back')}</Button>}
        <span className="font-semibold text-lg leading-none">{t('settings.title')}</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <SettingsNav offered={offered} current={view.section} entries={entries} onPick={(section) => setView({ section })} onPickEntry={pickEntry} />
        <main className="flex min-w-0 flex-1 flex-col">
          <div ref={scroller} className="flex-1 overflow-y-auto px-12 py-8">
            <OpenSettingsContext.Provider value={openWithin}>
            <LeaveSettingsContext.Provider value={requestLeave}>
            <SectionContent
              key={revision} proposal={proposal} review={review} onOpenWorkspaces={() => setView({ section: 'workspaces' })} onOpenRules={() => setView({ section: 'rules' })} section={view.section} protocol={protocol} variables={variables} forms={forms} onSection={(section) => setView({ section })} language={view.language} machine={view.machine} onLanguage={(language) => setView({ section: 'editor', language })} draft={draft} info={info} state={state} tours={tours} error={error} source={source} onChange={applyEdit} onCapSaved={capSaved}
              flow={{
                newFlow: view.newFlow === true,
                // #565: by the saved draft's id, so a flow renamed in the draft still counts its saved tasks; a new one counts none
                flowTasks: (id) => flowTaskCount(saved.flows.find((f) => f.id === id)?.name ?? '', info.config?.comb.flows ?? [], state?.tasks ?? []),
                savedFlow: (id) => info.config?.comb.flows.find((f) => f.name === saved.flows.find((d) => d.id === id)?.name),
                tasks: state?.tasks ?? [],
                options, githubProjects, github, filterOptions, focus, isSaveRefused: saveError !== undefined, stage: view.stage === undefined ? undefined : { id: view.stage, n: jump?.n ?? 0 },
                onConnectGithub: () => void connect(), onLoadProjects: (row) => void loadProjects(row), onLoadColumns: (row) => void loadColumns(draft, row),
                jiraOptions: jira.rows, onLoadJira: (row, load) => loadJira(draft, row, load), onLoadClickup: loadClickupRow,
                onOpenSource: (id) => setView({ section: 'flow', source: id }), onAddSource: addSource, onOpenRules: () => setView({ section: 'rules' }),
              }}
            />
            </LeaveSettingsContext.Provider>
            </OpenSettingsContext.Provider>
          </div>
          {isFormSection(view.section) && (review.isShown && changed.length === 0
            ? <ProposalBar review={review} isUnsaved={forms.isUnsaved} />
            : <SettingsFooter changed={changed} saving={saving} savableUnchanged={!info.configured} saveError={saveError} note={review.isShown ? t('proposal.bar.saveFirst') : undefined} isHeld={nestedProblem(draft.sources) !== undefined || isPlaceHeld(draft.workspaces) || isJoining || applied.isWaiting} onRevert={() => setConfirm('revert')} onSave={() => void save()} />)}
        </main>
      </div>
      <Confirm open={confirm !== undefined} onOpenChange={(open) => { if (!open) setConfirm(undefined); }} title={t('confirm.title.discardSettings')} message={t(isWriting && confirm !== 'revert' ? 'settings.discard.writing' : 'settings.discard.message')} confirmLabel={t('settings.discard.confirm')} onConfirm={discard} />
      <Confirm open={moves !== undefined} onOpenChange={(open) => { if (!open) setMoves(undefined); }} title={t('confirm.title.deleteStages')} message={deletionMessage(moves ?? [])} confirmLabel={t('settings.stages.deleteMoves.confirm')} onConfirm={() => void save(true, true)} />
    </div>
    </ClickupScopesContext.Provider>
    </WorkspaceColorsContext.Provider>
  );
}
