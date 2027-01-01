import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/lib/toast';
import { DecompositionHost } from '@/components/DecompositionDialog';
import { CopyToastHost } from '@/components/CopyToastHost';
import { MergeToastHost } from '@/components/MergeToastHost';
import { ProposalToastHost } from '@/components/ProposalToast';
import { NewWorkspaceHost } from '@/components/new-workspace/NewWorkspaceHost';
import { ReportHost } from '@/components/ReportDialog';
import { Toaster } from '@/components/ui/sonner';
import { FullScreenContext, useFullScreen } from '@/hooks/use-full-screen';
import { closeTabSettings, SetupProviders, taskRefsOf, useAppSetup } from '@/app-setup';
import { Dashboard } from '@/components/Dashboard';
import type { Selection } from '@/components/DetailPanel';
import { Settings } from '@/components/settings/Settings';
import { DevToolsTip } from '@/components/tour/DevToolsTip';
import { Tour } from '@/components/tour/Tour';
import { factsOf } from '@/components/tour/tour-steps';
import { ReviewerContext, type ReviewerSettings, reviewerSaver } from '@/hooks/use-reviewer';
import { SignalsContext, type SignalsSettings, signalsSaver } from '@/hooks/use-signals';
import { useDevTools } from '@/hooks/use-dev-tools';
import { useTelemetry } from '@/hooks/use-telemetry';
import { useHiveState } from '@/hooks/use-hive-state';
import type { FlowPickState } from '@/hooks/use-flow-pick';
import { useSettingsInfo } from '@/hooks/use-settings-info';
import { LOCALE } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { askForWorkspace, isSettingsHeld } from '@/lib/open-workspace';
import { onProposalEvent } from '@/lib/proposals';
import { languageView, type SettingsView } from '@/lib/settings-sections';
import { listenFrameKeys, runShortcut } from '@/lib/dock-layout';
import { isViewStateLoaded } from '@/lib/view-state';
import { terminalFontStack } from '@/lib/xterm-setup';
import { REVIEWER_DEFAULTS, type LanguageId, type MachineId, type SettingsResult } from '../types';
import { HIVE_SOURCE } from '../tasks';
import { TOUR_STEPS, type TourStep } from '../view-state';

// window:select comes from main over IPC (#192): only a task request with a string id is taken (#283: the menu opens the task's panel).
function isTaskSelection(value: unknown): value is Selection {
  return typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>).taskId === 'string';
}

// window:select also carries the menu bar's Settings… request (#195): untrusted IPC, so its shape is checked too.
function isSettingsRequest(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return (value as Record<string, unknown>).view === 'settings';
}

export function App() {
  const { info, error: settingsError, reload } = useSettingsInfo();
  const { state, effective, picks, connected, tick } = useHiveState();
  // Settings is a full page over the dashboard once configured (#294, #510); the first-run form has no state of its own here.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsView, setSettingsView] = useState<SettingsView>(); // the footer's editar regras opens Settings on rules, a source's configurar on its detail page
  const [settingsRun, setSettingsRun] = useState(0); // #1410: a new one mounts Settings again
  const [selected, setSelected] = useState<Selection>();
  const openTask = useCallback((taskId: string) => setSelected({ taskId }), []);
  const [pending, setPending] = useState<Selection>(); // a menu bar request (#192) waiting for `state` to hold its task
  const devTools = useDevTools(); // #937: the macOS permission the tour and its tip ask for
  const telemetry = useTelemetry(); // #761: the answer the tour asks for and Settings changes
  const [replay, setReplay] = useState<TourStep>(); // #937: the step a replay of the tour is on
  const flowPick = useRef<FlowPickState>(undefined); // #368: what the tour's flow step holds
  const [isTipOff, setIsTipOff] = useState(false); // #937: until the page opens again, by its × or by a tour step shown; here, since Tour unmounts under Settings
  const turnTipOff = useCallback(() => setIsTipOff(true), []);
  const isFullScreen = useFullScreen(); // #295: before any early return, so the setup form's Settings gets its insets too

  const openSettings = useCallback((view: SettingsView): void => { setSettingsView(view); setSettingsOpen(true); }, []);
  const openLanguage = useCallback((language: LanguageId, machine?: MachineId) => openSettings(languageView(language, machine)), [openSettings]);
  const setup = useAppSetup({ info, reload, state, connected, openLanguage });
  // #1341: an agent installed in Settings is in the menus once it closes. Never while it is open: a new info resets its draft. A save reads the
  // info itself. The ref is for the menu bar's listener, which is set once and may be called with Settings closed
  const isSettingsOpen = useRef(false);
  useEffect(() => { isSettingsOpen.current = settingsOpen; }, [settingsOpen]);
  const leaveSettings = useCallback((): void => {
    if (isSettingsOpen.current) reload().catch((err: Error) => { toast.error(err.message); });
    setSettingsOpen(false);
    setSettingsView(undefined); // #1400: a folder to add is asked for once
  }, [reload]);
  // #1411: a proposal applied from another window, or answered after Settings closed. An open page takes the values itself, keeping its draft
  useEffect(() => onProposalEvent(() => {
    if (!isSettingsOpen.current) reload().catch((err: Error) => { toast.error(err.message); });
  }), [reload]);
  // #1400: a new workspace shows on its local activity, unless an open Settings page would lose something; isForced: the user asked for it
  const openWorkspace = useCallback((name: string, isForced = false): boolean => {
    if (!isForced && isSettingsHeld()) return false;
    leaveSettings();
    askForWorkspace(name);
    return true;
  }, [leaveSettings]);
  // The panel follows its task: gone from the Hive → closed. A task id is never reused by another task, so a stale selection can never open
  // on someone else's task.
  useEffect(() => {
    if (!selected) return;
    if (!state?.tasks.some((c) => c.item.itemId === selected.taskId)) setSelected(undefined);
  }, [state, selected]);
  // A worker line of the menu bar (#192): main asks for that task's panel. The panel lives on the dashboard, so the settings
  // page is closed and its edits dropped, without the discard confirm Cancel asks: the menu is an explicit navigation. The
  // request waits for `state` and is dropped when a loaded state lacks the task. The menu's Settings… (#195) opens the page instead; one already open stays as it is, keeping its edits.
  useEffect(() => {
    window.hive?.onSelect((selection) => {
      if (isSettingsRequest(selection)) { setSettingsOpen(true); return; }
      if (!isTaskSelection(selection)) return;
      leaveSettings();
      setPending(selection);
    });
  }, [leaveSettings]); // one function for the page's life, as reload is: the bridge adds a listener on each call
  useEffect(() => listenFrameKeys(), []); // #906: a global key pressed inside the design or diagram frame
  useEffect(() => {
    if (!pending || !state) return;
    if (state.tasks.some((c) => c.item.itemId === pending.taskId)) setSelected(pending);
    setPending(undefined);
  }, [state, pending]);

  // The template reviewer's setting (#329) for the plugins view's menu: the saved key, and its write, which posts it with the prefix as the
  // close-tab notices post theirs and reloads the info; a failed reload is a toast, as theirs is
  const reviewer = useMemo<ReviewerSettings>(() => ({
    config: info?.config?.reviewer ?? REVIEWER_DEFAULTS,
    save: reviewerSaver(info?.config?.comb.prefix, () => reload().catch((err: Error) => { toast.error(err.message); })),
  }), [info, reload]);
  // The signal table's write for the tasks sidebar's automação (#573), built like the reviewer's: the prefix, then the info reloaded so
  // Settings opens on the saved table
  const signalsSettings = useMemo<SignalsSettings>(() => ({
    save: signalsSaver(info?.config?.comb.prefix, () => reload().catch((err: Error) => { toast.error(err.message); })),
  }), [info, reload]);
  if (settingsError) return <p className="p-4 pt-11 text-destructive">{settingsError}</p>;
  if (!info || !setup.language) return null;
  const sources = { sources: info.config?.comb.sources ?? [], hiveSource: info.config?.comb.hiveSource ?? true, createIn: info.config?.comb.createIn ?? HIVE_SOURCE, auth: info.config?.auth?.github ?? 'cli', onConfigure: (source: string) => openSettings({ section: 'flow', source }), onAdd: () => openSettings({ section: 'flow' }) } as const;

  const closeTab = closeTabSettings(info, reload, openSettings);
  // A task reference clicked in a panel tab (#588) opens that task's panel, as the menu bar's window:select does (#192, #283)
  const taskRefs = taskRefsOf(info, openTask);

  // #1410: a save that added a workspace shows the page again on its card, where the offer is. Mounted again and not resynced: a resync gives
  // every row a new id, and the source pickers load by those once, on mount. The first run has no Settings to come back to.
  // #1411: one made from a proposal's page comes back to it, to apply
  async function onSaved(_result: SettingsResult, [added]: readonly string[], proposal?: string): Promise<void> {
    const next = await reload();
    setup.applyLanguage(next.language);
    const back = proposal === undefined ? { workspace: added } : { proposal };
    if (info?.configured && (added !== undefined || proposal !== undefined)) {
      setSettingsView({ section: 'workspaces', ...back });
      setSettingsRun((n) => n + 1);
      return;
    }
    setSettingsOpen(false);
    setSettingsView(undefined);
  }

  // #937: every step again, over the activities view, where the first of them point
  function replayTour(): void {
    leaveSettings();
    setReplay(TOUR_STEPS[0]);
    runShortcut('viewActivities');
  }

  // The first run has no dashboard to show behind it, and no Cancel (#294): a full page, same as always.
  if (!info.configured) {
    return (
      <>
        <Settings info={info} state={state} onSaved={onSaved} />
        <Toaster theme={setup.theme} />
        <ReportHost />
      </>
    );
  }

  return (
    <>
      {/* #510: the dashboard stays mounted under the Settings page, so its terminals keep their sessions; inert keeps focus and clicks off it */}
      <FullScreenContext.Provider value={isFullScreen}>
      <div className="contents" inert={settingsOpen}>
        <SetupProviders info={info} setup={setup} closeTab={closeTab} taskRefs={taskRefs}>
          <OpenSettingsContext.Provider value={openSettings}>
          <ReviewerContext.Provider value={reviewer}>
            <SignalsContext.Provider value={signalsSettings}>
              <Dashboard state={state} effective={effective} picks={picks} selected={selected} locale={LOCALE[setup.language]} tick={tick} hasSource={(info.config?.comb.sources.length ?? 0) > 0} fileLinks fontFamily={terminalFontStack(info.config?.terminalFont ?? '')} sources={sources} onSelect={setSelected} onEditRules={() => openSettings({ section: 'rules' })} onAddWorkspace={() => openSettings({ section: 'workspaces' })} onOpenSettings={() => setSettingsOpen(true)} openShortcuts={() => openSettings({ section: 'shortcuts' })} onOpenFlowSettings={() => openSettings({ section: 'flow' })} onNewFlow={() => openSettings({ section: 'flow', newFlow: true })} sidebarsPerView={info.config?.sidebarsPerView} />
            </SignalsContext.Provider>
          </ReviewerContext.Provider>
          </OpenSettingsContext.Provider>
        </SetupProviders>
      </div>
      </FullScreenContext.Provider>
      {settingsOpen && <Settings key={settingsRun} info={info} state={state} view={settingsView} tours={{ devTools, telemetry, onReplay: replayTour }} onSaved={onSaved} onCancel={leaveSettings} />}
      {/* #657: over the dashboard, never over Settings: the workspace step's own click opens Settings, and the card waits until it closes */}
      {!settingsOpen && isViewStateLoaded() && <Tour info={info} facts={factsOf(info, state, selected?.fromActivity === true)} agents={info.agents} tools={info.tools} onChecked={reload} devTools={devTools} telemetry={telemetry} replay={replay} onReplay={setReplay} flowPick={flowPick} onShown={turnTipOff}>{!isTipOff && devTools.known && <DevToolsTip devTools={devTools} onClose={turnTipOff} />}</Tour>}
      {/* #1342: a refused run's toast leads to Settings, so the toasts get the way there too */}
      <OpenSettingsContext.Provider value={openSettings}><Toaster theme={setup.theme} /></OpenSettingsContext.Provider>
      <DecompositionHost state={state} />
      <MergeToastHost state={state} openTask={openTask} />
      <CopyToastHost state={state} />
      <ProposalToastHost connected={connected} openSettings={openSettings} />
      <NewWorkspaceHost
        workspaces={info.config?.comb.workspaces ?? []} onOpen={openWorkspace} onAddFolder={(folder) => openSettings({ section: 'workspaces', folder })} onOpenAccounts={() => openSettings({ section: 'execution' })}
        onSaved={() => { if (!settingsOpen) reload().catch((err: Error) => { toast.error(err.message); }); }}
      />
      <ReportHost />
    </>
  );
}
