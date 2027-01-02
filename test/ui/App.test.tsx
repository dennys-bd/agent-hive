import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '@/App';
import { runRefusalToast } from '@/components/run-refusal-toast';
import { setLanguage, t } from '@/i18n';
import { loadViewState, resetViewState } from '@/lib/view-state';
import { emitMachineInstall } from '@/lib/machine-events';
import { emitProposalEvent, openOffers, resetProposals } from '@/lib/proposals';
import { toast } from '@/lib/toast';
import { answerOf, LOCAL } from './machines-fixtures';
import { READY, SETUP, shownOf, summaryOf } from './proposal-kit';
import type { DevToolsInfo, Stage, SettingsInfo, Worker, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, AGENT_TIERS_DEFAULT, EDITOR_DEFAULTS, REVIEWER_DEFAULTS, MCP_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { activityIdOf, withPointedWork, type WithWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';

// App owns the selection; mocking its network hooks lets the test drive `state` directly without a real
// EventSource/fetch, and isolates the regression (App must clear a stale selection) from the network plumbing.
let currentState: State | undefined;

// A mutable box read by the mocked hook below (#294): tests that need `info.configured` false, or a save that
// resolves onSaved's `reload()`, swap it in before rendering. vi.hoisted keeps it reachable from the hoisted vi.mock.
const setupInfoBox = vi.hoisted(() => {
  const box = { info: { configured: true, home: '/home', language: 'pt', agents: [{ agent: 'claude', available: true }] } as SettingsInfo, reload: vi.fn(async (): Promise<SettingsInfo> => box.info) };
  return box;
});

vi.mock('@/hooks/use-hive-state', () => ({
  useHiveState: () => ({ state: currentState, connected: true, tick: 0 }),
}));
vi.mock('@/hooks/use-settings-info', () => ({
  useSettingsInfo: () => ({ info: setupInfoBox.info, error: undefined, reload: setupInfoBox.reload }),
}));
const devToolsBox = vi.hoisted((): { known: DevToolsInfo } => ({ known: { supported: false } }));
vi.mock('@/hooks/use-dev-tools', () => ({ useDevTools: () => ({ info: devToolsBox.known, known: devToolsBox.known, refresh: async () => undefined }) })); // #937
vi.mock('@/components/settings/TelemetryHistory', () => ({ TelemetryHistory: () => null })); // #761: this file's fetch mocks answer no page
vi.mock('@/hooks/use-telemetry', () => { // #761: blocked, so the tour asks nothing
  const telemetry = { info: { status: { state: 'disabled', reason: 'no_key' }, stored: 0 }, isUnsaved: false, refresh: async () => undefined, choose: async () => undefined, erase: async () => undefined };
  return { useTelemetry: () => telemetry };
});
vi.mock('@/hooks/use-comments', () => ({ useComments: () => ({ kind: 'unsupported' }) }));
vi.mock('@/hooks/use-task-files', () => ({ useTaskFiles: () => [] })); // #258: this file's fetch mocks are not shaped like TaskFile[]

const defaultSetupInfo: SettingsInfo = { configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }] };
// A config complete enough for validateSettings to pass with no edits (#294): no source, one stage, one workspace.
const savableSetupInfo: SettingsInfo = {
  ...defaultSetupInfo,
  config: {
    auth: { github: 'cli' },
    comb: { prefix: 'HIVE', hiveSource: true, createIn: 'hive', workspaces: [{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }], sources: [], flows: [{ name: 'main', stages: [{ name: 'fila', from: {} }], transitions: [] }], commands: [] },
    logLevel: 'info', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, claudePlanSidebar: false, keepDeletedOut: true, linuxStallLimit: 10, budget: {}, usageRules: [], commandSemaphores: [], accounts: {}, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], variables: {}, variableDefinitions: {}, shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: EDITOR_DEFAULTS, reviewer: REVIEWER_DEFAULTS, mcp: MCP_DEFAULTS,
  },
};

beforeEach(() => { setLanguage('pt'); currentState = undefined; setupInfoBox.info = defaultSetupInfo; devToolsBox.known = { supported: false }; setupInfoBox.reload.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const stages: Stage[] = [{ name: 'dev', from: { board: ['Ready'] }, prompt: '/hive-build {url}' }];
const task = (id: string, workerId?: string): WithWork => ({
  item: { itemId: `I${id}`, id, title: `Task ${id}`, body: '', url: `https://github.com/acme/r/issues/${id}` },
  stage: 'dev', boardColumn: 'Ready', auto: true, workerId,
});
const worker = (taskId?: string): Worker => ({ id: 's1', status: taskId ? 'working' : 'empty', ...(taskId ? { activityId: activityIdOf(taskId) } : {}) });
const state = (tasks: WithWork[], s: Worker): State => withPointedWork({ signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [s], ...flowed(stages, []), tasks, sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, terminals: [] });

// window.hive as the preload exposes it (#192): the returned function delivers what main's window:select carries, inside act
let offFrameKey = vi.fn();
function stubBridge(): (selection: unknown) => void {
  offFrameKey = vi.fn();
  let listener: (selection: unknown) => void = () => {};
  vi.stubGlobal('hive', { chooseFolder: vi.fn(), focusTab: vi.fn(async () => false), onDock: vi.fn(), onCloseKey: vi.fn(), themeResolved: vi.fn(), settingsChanged: vi.fn(async () => {}), onSelect: (callback: (selection: unknown) => void) => { listener = callback; }, onFrameKey: vi.fn(() => offFrameKey) });
  return (selection) => { act(() => listener(selection)); };
}

test('App subscribes to the keys main takes from a focused frame and unsubscribes on unmount (#906)', () => {
  stubBridge();
  currentState = state([], worker());
  const { unmount } = render(<App />);
  expect(window.hive?.onFrameKey).toHaveBeenCalledTimes(1);
  expect(offFrameKey).not.toHaveBeenCalled();
  unmount();
  expect(offFrameKey).toHaveBeenCalledTimes(1);
});

// A task with no worker shows its content bare (#209): no tab bar of its own inside the task, and no tabpanel left without a tab. Scoped to
// the aside itself (#342): the dock group around it always shows its own tablist, one tab per docked panel, even alone.
const expectTaskAlone = (): void => {
  const aside = screen.getByRole('complementary');
  expect(within(aside).queryByRole('tablist')).not.toBeInTheDocument();
  expect(within(aside).queryByRole('tabpanel')).not.toBeInTheDocument();
  expect(aside).toHaveTextContent('etapa dev');
};

test('a board task opens its panel, which stays open while the task is in the Hive; the task leaves → it closes, and a new task in the same worker does not reopen it (#283)', async () => {
  const user = userEvent.setup();
  currentState = state([task('1', 's1')], worker('I1'));
  const { rerender } = render(<App />);
  await user.click(screen.getByRole('button', { name: 'tarefas' })); // the window opens on Atividades (#746)
  await user.click(within(screen.getByRole('main')).getByText('#1 Task 1'));
  expectTaskAlone();
  currentState = state([task('1')], worker()); // the run ended; the task stays in its stage
  rerender(<App />);
  expectTaskAlone();
  currentState = state([], worker());
  rerender(<App />);
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  currentState = state([task('2', 's1')], worker('I2'));
  rerender(<App />);
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
});

test('the dashboard wrapper fills the viewport height and main takes the remaining space', () => {
  currentState = state([], worker());
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'tarefas' }));
  const main = screen.getByRole('main');
  expect(main.className).toEqual(expect.stringContaining('min-h-0'));
  expect(main.className).toEqual(expect.stringContaining('flex-1'));
  expect(main.closest('.h-screen')).not.toBeNull(); // main sits inside the terminal split (#251), itself inside the h-screen wrapper
});

test('the window frame clips instead of hiding, so scrollIntoView cannot scroll it (#1200)', () => {
  currentState = state([], worker());
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'tarefas' }));
  const root = screen.getByRole('main').closest('.h-screen');
  expect(root).toHaveClass('relative', 'overflow-clip');
  expect(root).not.toHaveClass('overflow-hidden');
});

test('the max workers control lives in the Automação tab, in neither the header nor the footer, which holds no signal (#146, #456, #227)', () => {
  currentState = state([], worker());
  render(<App />);
  const header = document.querySelector('header')!;
  const footer = screen.getByRole('contentinfo');
  expect(within(screen.getByRole('region', { name: 'Tarefas' })).getByLabelText('máx.')).toBeInTheDocument();
  expect(within(header).queryByLabelText('máx.')).not.toBeInTheDocument();
  expect(within(footer).queryByLabelText('máx.')).not.toBeInTheDocument();
  expect(within(footer).queryByRole('status')).not.toBeInTheDocument(); // the signal is the header brand's mark (#227)
});

test('a click on a stopped task opens the panel on the details panel with no Worker tab; its iniciar button only starts it', async () => {
  const user = userEvent.setup();
  // one body for both calls: the bases GET (#131) says the worktree exists, so the Start dialog asks no base; the start POST reads ok
  const body = JSON.stringify({ ok: true, hasWorktree: true, defaultRef: 'origin/main', tasks: [], local: [], remote: [] });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })));
  currentState = state([task('1')], worker());
  render(<App />);
  await user.click(screen.getByRole('button', { name: 'tarefas' })); // the window opens on Atividades (#746)
  await user.click(screen.getByRole('button', { name: 'iniciar' }));
  const run = screen.getByRole('button', { name: /executar etapas/ });
  await waitFor(() => expect(run).toBeEnabled());
  await user.click(run);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  await user.click(screen.getByText('#1 Task 1'));
  expect(screen.getByRole('complementary')).toBeInTheDocument();
  expectTaskAlone();
});

test('a worker line of the menu bar (#192): a request that arrives before the state waits for it, then opens that task\'s panel (#283)', () => {
  const select = stubBridge();
  const { rerender } = render(<App />);
  select({ taskId: 'I1' });
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();

  currentState = state([task('1', 's1')], worker('I1'));
  rerender(<App />);
  expect(screen.getByRole('complementary')).toBeInTheDocument();
  expectTaskAlone();
});

test('a menu request for a task the loaded state does not hold is dropped, and does not open when the task shows up later; a malformed one is ignored (#192)', () => {
  const select = stubBridge();
  currentState = state([], worker());
  const { rerender } = render(<App />);
  select({ taskId: 'I1' });
  select({ taskId: 7 }); // not a task line: the id is not a string
  currentState = state([task('1', 's1')], worker('I1'));
  rerender(<App />);
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
});

test('a menu request received on the settings form leaves it for the dashboard and opens that task\'s panel (#192, #283)', () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  const select = stubBridge();
  currentState = state([task('1', 's1')], worker('I1'));
  render(<App />);
  select({ view: 'settings' });
  expect(screen.getByText('configuração')).toBeInTheDocument();

  select({ taskId: 'I1' });
  expect(screen.queryByText('configuração')).not.toBeInTheDocument();
  expectTaskAlone();
});

test('the menu bar\'s Settings… switches the dashboard to the settings form (#195)', () => {
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  expect(screen.queryByText('configuração')).not.toBeInTheDocument();

  select({ view: 'settings' });
  expect(screen.getByText('configuração')).toBeInTheDocument();
});

test('a Settings… request while the form is already open leaves its edits alone (#195)', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  select({ view: 'settings' });
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x'); // the edit that must survive the Settings… request

  select({ view: 'settings' });
  expect(screen.getByText('configuração')).toBeInTheDocument();
  expect((screen.getByLabelText(t('settings.terminalFont')) as HTMLInputElement).value.endsWith('x')).toBe(true);
});

test('a malformed Settings… payload is ignored (#195)', () => {
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  select({ view: 'not-settings' });
  select({});
  select(null);
  expect(screen.queryByText('configuração')).not.toBeInTheDocument();
});

test('Settings opens as a page over the dashboard, which stays mounted and inert (#294, #510)', () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  currentState = state([], worker());
  const select = stubBridge();
  render(<App />);

  select({ view: 'settings' }); // Settings opens from the menus or its shortcut (#499)

  expect(screen.getByRole('navigation', { name: t('settings.nav') })).toBeInTheDocument();
  // The dashboard stays mounted (#510): its view rail, found with hidden: true since inert hides it from the a11y tree, is still in the DOM.
  expect(within(screen.getByRole('navigation', { name: t('rail.label'), hidden: true })).getByRole('button', { name: t('rail.flow'), hidden: true }).closest('[inert]')).not.toBeNull();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('the shortcut map\'s link closes it and opens Settings on atalhos; over the Settings page the key does nothing (#639)', async () => {
  const user = userEvent.setup();
  setupInfoBox.info = savableSetupInfo;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  stubBridge();
  currentState = state([], worker());
  render(<App />);
  const mapKey = (): boolean => fireEvent.keyDown(window, { key: '/', code: 'Slash', ctrlKey: true }); // off macOS (#639)
  mapKey();
  await user.click(within(screen.getByRole('dialog', { name: 'atalhos' })).getByRole('button', { name: 'editar em configurações › atalhos' }));
  expect(screen.queryByRole('dialog', { name: 'atalhos' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('atalhos');
  mapKey();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a save closes the settings page (#294)', async () => {
  const user = userEvent.setup();
  setupInfoBox.info = savableSetupInfo;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/settings') return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  currentState = state([], worker());
  const select = stubBridge();
  render(<App />);
  select({ view: 'settings' }); // Settings opens from the menus or its shortcut (#499)
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x'); // a save is disabled with no change (#510)

  await user.click(screen.getByRole('button', { name: t('settings.save') }));

  await waitFor(() => expect(screen.queryByText('configuração')).not.toBeInTheDocument());
  expect(setupInfoBox.reload).toHaveBeenCalledTimes(1); // the save's own (#1341)
});

test('a row edited in the automação section posts the table with the config\'s prefix, no Settings opened (#573)', async () => {
  const user = userEvent.setup();
  setupInfoBox.info = savableSetupInfo;
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  currentState = { ...state([], worker()), signal: 'yellow' };
  render(<App />);
  const row = t('settings.signal.control', { row: t('settings.signal.workerless'), signal: 'yellow' });
  await user.click(screen.getByRole('button', { name: 'tarefas' })); // the window opens on Atividades (#746)
  await user.click(within(screen.getByRole('region', { name: 'Tarefas' })).getByRole('switch', { name: row }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/settings', expect.anything()));
  const body = JSON.parse(String(fetchMock.mock.calls.find(([url]) => String(url) === '/settings')?.[1]?.body));
  expect(body).toEqual({
    prefix: 'HIVE',
    signals: { ...SIGNALS_DEFAULTS, yellow: { ...SIGNALS_DEFAULTS.yellow, workerless: false }, red: { ...SIGNALS_DEFAULTS.red, workerless: false } },
  });
  expect(screen.queryByText(t('settings.title'))).not.toBeInTheDocument();
});

test('an unconfigured info renders the full-page setup, with no dashboard mounted (#294)', () => {
  setupInfoBox.info = { ...defaultSetupInfo, configured: false };
  currentState = undefined;
  render(<App />);

  expect(screen.getByText(t('settings.title'))).toBeInTheDocument();
  expect(screen.getByRole('navigation', { name: t('settings.nav') })).toBeInTheDocument();
  // no Dashboard mounted behind the first-run form (#294): Settings' own `<main>` is not the Dashboard's
  expect(screen.queryByRole('navigation', { name: t('rail.label') })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a new home\'s tour shows over the dashboard; a home without the tour key shows none (#657)', async () => {
  resetViewState({ tour: { seen: [], done: false } });
  currentState = state([], worker());
  const { unmount } = render(<App />);
  expect(await screen.findByRole('dialog', { name: t('tour.step', { n: 1, total: 7 }) })).toBeInTheDocument();
  unmount();
  resetViewState();
  currentState = state([], worker());
  render(<App />);
  await screen.findByRole('contentinfo'); // the dashboard rendered
  expect(screen.queryByRole('dialog', { name: t('tour.step', { n: 1, total: 7 }) })).toBeNull();
});

test('after a view state that did not load no tour shows, since its empty progress is not the home\'s (#937)', async () => {
  devToolsBox.known = { supported: true, status: 'notAllowed', app: { id: 'com.agenthive.app', name: 'Agent Hive', isHive: true }, losses: 0 };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))));
  currentState = state([], worker());
  resetViewState();
  const { unmount } = render(<App />);
  expect(await screen.findByRole('dialog', { name: t('devTools.title') })).toBeInTheDocument();
  unmount();
  await loadViewState();
  render(<App />);
  await screen.findByRole('contentinfo');
  expect(screen.queryByRole('dialog')).toBeNull();
});

const missing = (losses: number): DevToolsInfo => ({ supported: true, status: 'notAllowed', app: { id: 'com.agenthive.app', name: 'Agent Hive', isHive: true }, losses });

test('the Developer Tools tip shows after the tour, in another opening and never in the one that showed a step; its × holds under Settings too (#937)', async () => {
  const user = userEvent.setup();
  const select = stubBridge();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  devToolsBox.known = missing(0);
  setupInfoBox.info = savableSetupInfo;
  currentState = state([], worker());
  resetViewState();
  const first = render(<App />);
  await user.click(await screen.findByRole('button', { name: t('tour.new.done') }));
  expect(screen.queryByRole('dialog')).toBeNull(); // the step was shown: no tip on top of it
  first.unmount();
  render(<App />);
  await user.click(await screen.findByRole('button', { name: t('devTools.close') }));
  expect(screen.queryByRole('dialog')).toBeNull();
  select({ view: 'settings' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByText(t('settings.title'))).not.toBeInTheDocument());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('replay tour closes Settings, opens the activities view and starts on the first step, with the tour long done (#937)', async () => {
  const user = userEvent.setup();
  const select = stubBridge();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  setupInfoBox.info = savableSetupInfo;
  currentState = state([], worker());
  resetViewState();
  render(<App />);
  await user.click(screen.getByRole('button', { name: 'tarefas' }));
  select({ view: 'settings' });
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.click(screen.getByRole('button', { name: t('settings.tours.replay') }));
  expect(screen.queryByText(t('settings.title'))).not.toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: t('tour.step', { n: 1, total: 7 }) })).toHaveTextContent(t('tour.tools.title'));
  expect(screen.getByRole('button', { name: 'atividades' })).toHaveAttribute('aria-current', 'page');
});

const emptyAnswers = (): void => { vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))); };

test('leaving Settings without a save reads the info again, by Esc, by a task of the menu bar and by the tour\'s replay (#1341)', async () => {
  const user = userEvent.setup();
  emptyAnswers();
  setupInfoBox.info = savableSetupInfo;
  const select = stubBridge();
  currentState = state([task('1', 's1')], worker('I1'));
  render(<App />);
  select({ taskId: 'I1' }); // Settings is not open: nothing to read again
  expect(setupInfoBox.reload).not.toHaveBeenCalled();
  select({ view: 'settings' });
  await user.keyboard('{Escape}');
  expect(setupInfoBox.reload).toHaveBeenCalledTimes(1);
  select({ view: 'settings' });
  select({ taskId: 'I1' });
  expect(setupInfoBox.reload).toHaveBeenCalledTimes(2);
  select({ view: 'settings' });
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.click(screen.getByRole('button', { name: t('settings.tours.replay') }));
  expect(setupInfoBox.reload).toHaveBeenCalledTimes(3);
});

test('a read that fails after Settings closed is a toast, and Settings stays closed (#1341)', async () => {
  const user = userEvent.setup();
  emptyAnswers();
  const error = vi.spyOn(toast, 'error');
  setupInfoBox.info = savableSetupInfo;
  setupInfoBox.reload.mockRejectedValueOnce(new Error('offline'));
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  select({ view: 'settings' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(error).toHaveBeenCalledWith('offline'));
  expect(screen.queryByText(t('settings.title'))).not.toBeInTheDocument();
  error.mockRestore();
});

test('an install that ends while Settings is open shows in its row and leaves the unsaved edits alone (#1341)', async () => {
  const user = userEvent.setup();
  const facts = { wsl: false, defaultDistro: undefined };
  const withClaude = { ...LOCAL, agents: LOCAL.agents?.map((a) => (a.agent === 'claude' ? { ...a, available: true } : a)) };
  let machines = answerOf([withClaude], facts);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    new Response(String(input) === '/machines' ? JSON.stringify(machines) : '[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  setupInfoBox.info = savableSetupInfo;
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  select({ view: 'settings' });
  await user.click(screen.getByRole('button', { name: t('settings.section.execution') }));
  await user.type(screen.getByLabelText(t('settings.agentArgs', { agent: 'claude' })), '--verbose');
  await screen.findAllByRole('button', { name: t('settings.install.do.install') });
  expect(screen.queryByLabelText(t('settings.agentArgs', { agent: 'copilot' }))).not.toBeInTheDocument();
  machines = answerOf([{ ...withClaude, agents: withClaude.agents?.map((a) => ({ ...a, available: true })), lacks: [] }], facts);
  act(() => emitMachineInstall({ machine: 'local', tool: 'copilot', state: { state: 'done', found: true } }));
  expect(await screen.findByLabelText(t('settings.agentArgs', { agent: 'copilot' }))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.agentArgs', { agent: 'claude' }))).toHaveValue('--verbose');
  expect(setupInfoBox.reload).not.toHaveBeenCalled();
});

test('a refused terminal\'s toast opens Settings on workspaces, also over an open page, whose unsaved edit stays (#1342)', async () => {
  const user = userEvent.setup();
  const machines = answerOf([LOCAL], { wsl: false, defaultDistro: undefined });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    new Response(String(input) === '/machines' ? JSON.stringify(machines) : '[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  setupInfoBox.info = savableSetupInfo;
  stubBridge();
  currentState = state([], worker());
  render(<App />);
  const refuse = (): void => { act(() => runRefusalToast(Object.assign(new Error('o terminal local precisa do Git for Windows: https://gitforwindows.org'), { code: 'machine_needs' }))); };
  const SLOW_FIND_MS = 4000; // a role lookup over the whole app takes half of the default second on an idle machine, and more than it on a CI runner
  // fireEvent: once the focused element was removed, jsdom gives the next focus the document as relatedTarget, which sonner then tries to focus; a browser gives null
  const follow = async (): Promise<void> => { fireEvent.click(await screen.findByRole('button', { name: 'instalar em configurações › workspaces' }, { timeout: SLOW_FIND_MS })); };
  refuse();
  await follow();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('workspaces');
  await waitFor(() => expect(screen.queryByText('o terminal local precisa do Git for Windows')).not.toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x');
  refuse();
  await follow();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('workspaces');
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  expect(screen.getByLabelText(t('settings.terminalFont'))).toHaveValue('x');
});

test('a proposal\'s toast opens Settings on its page, over an open page too, whose unsaved edit stays (#1410)', async () => {
  const user = userEvent.setup();
  const route = '/workspaces/proposals';
  let workspaces: unknown[] = [{ workspace: 'hive' }];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(String(input) === route ? JSON.stringify({ workspaces }) : '[]', { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  setupInfoBox.info = savableSetupInfo;
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(route));
  select({ view: 'settings' });
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x');
  workspaces = [{ workspace: 'hive', proposal: READY }];
  await act(async () => { emitProposalEvent('hive'); });
  const SLOW_FIND_MS = 4000; // as #1342's: a role lookup over the whole app is slow on a CI runner
  fireEvent.click(await screen.findByRole('button', { name: 'revisar' }, { timeout: SLOW_FIND_MS }));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('proposta para hive');
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  expect(screen.getByLabelText(t('settings.terminalFont'))).toHaveValue('x');
  resetProposals();
}, 15_000);

test('a save that added a workspace leaves Settings open on its card with the offer; put away, it stays quiet after Settings opens again (#1410)', async () => {
  const user = userEvent.setup();
  const machines = answerOf([LOCAL], { wsl: false, defaultDistro: undefined });
  const bodies: Record<string, unknown> = { '/settings': { ok: true }, '/machines': machines, '/workspaces/proposals': { workspaces: [{ workspace: 'hive' }] } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(bodies[String(input)] ?? []), { status: 200, headers: { 'content-type': 'application/json' } })));
  setupInfoBox.info = savableSetupInfo;
  const { config } = savableSetupInfo;
  const [hive] = config?.comb.workspaces ?? [];
  if (config === undefined || hive === undefined) throw new Error('the fixture has a workspace');
  const withApi: SettingsInfo = { ...savableSetupInfo, config: { ...config, comb: { ...config.comb, workspaces: [hive, { ...hive, name: 'api', path: '/api' }] } } };
  setupInfoBox.reload.mockImplementationOnce(async () => { setupInfoBox.info = withApi; return withApi; });
  const select = stubBridge();
  currentState = { ...state([], worker()), workspaces: ['hive', 'api'] };
  render(<App />);
  select({ view: 'settings' });
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.addFolder') }));
  const name = screen.getByLabelText(`${t('settings.workspaces.name')} 2`);
  await user.clear(name);
  await user.type(name, 'api');
  await user.type(screen.getByLabelText(`${t('settings.workspaces.path')} 2`), 'C:\\dev\\api'); // the machines fixture is a Windows one, which holds the save on a POSIX path
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  const offer = 'quer que o agente ajuste este workspace ao repositório?';
  expect(await screen.findByText(offer)).toBeInTheDocument();
  // the dashboard under the page has a section of the same name
  const apiCard = (): HTMLElement | undefined => screen.getAllByRole('region', { name: 'api' }).find((region) => region.closest('[data-settings-page]') !== null);
  const found = apiCard();
  if (found === undefined) throw new Error('the page has the card of the workspace just added');
  const card = within(found);
  expect(card.getByText(offer)).toBeInTheDocument();
  await waitFor(() => expect(apiCard()).toHaveClass('setting-highlight'));
  expect(screen.getByRole('button', { name: t('settings.save') })).toBeDisabled(); // nothing is unsaved
  await user.click(card.getByRole('button', { name: 'agora não' }));
  expect(openOffers()).toEqual([]);
  await user.click(screen.getByRole('button', { name: t('settings.back') }));
  await waitFor(() => expect(screen.queryByText(t('settings.title'))).not.toBeInTheDocument());
  select({ view: 'settings' });
  expect(screen.queryByText(offer)).not.toBeInTheDocument();
  expect(screen.getAllByText('ajustar ao repositório')).toHaveLength(2);
  resetProposals();
}, 15_000);

test('a save made from the proposal page shows it again, ready to apply (#1411)', async () => {
  const user = userEvent.setup();
  const shown = shownOf([SETUP]);
  const bodies: Record<string, unknown> = {
    '/settings': { ok: true }, '/machines': answerOf([LOCAL], { wsl: false, defaultDistro: undefined }),
    '/workspaces/proposals': { workspaces: [summaryOf(shown)] }, '/workspaces/hive/proposal': { proposal: shown },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(bodies[String(input)] ?? []), { status: 200, headers: { 'content-type': 'application/json' } })));
  setupInfoBox.info = savableSetupInfo;
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  select({ view: 'settings' });
  const SLOW_FIND_MS = 4000; // as #1342's: a role lookup over the whole app is slow on a CI runner
  await user.click(screen.getByRole('button', { name: t('settings.section.app') }));
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x');
  await user.click(screen.getByRole('button', { name: t('settings.section.workspaces') }));
  await user.click(await screen.findByRole('button', { name: 'revisar' }, { timeout: SLOW_FIND_MS }));
  expect(await screen.findByText(/ · salve ou cancele antes de aplicar a proposta$/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  expect(await screen.findByRole('button', { name: 'aplicar 1 item' }, { timeout: SLOW_FIND_MS })).toBeEnabled();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('proposta para hive');
  resetProposals();
}, 15_000);

test('a proposal applied with Settings closed brings the settings up to date; an open page takes it by itself (#1411)', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  setupInfoBox.info = savableSetupInfo;
  const select = stubBridge();
  currentState = state([], worker());
  render(<App />);
  const reloads = (): number => setupInfoBox.reload.mock.calls.length;
  const before = reloads();
  await act(async () => { emitProposalEvent('hive'); });
  expect(reloads()).toBe(before + 1);
  select({ view: 'settings' });
  await act(async () => { emitProposalEvent('hive'); });
  expect(reloads()).toBe(before + 1);
  resetProposals();
});
