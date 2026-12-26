import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { emitEditorInstall } from '@/lib/editor-install-events';
import type { EditorConfig, EditorInstalls, InstallState, SettingsInfo } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, AGENT_TIERS_DEFAULT, EDITOR_DEFAULTS, REVIEWER_DEFAULTS, MCP_DEFAULTS, SERVER_IDS, SHUTDOWN_IDLE_DEFAULT, SYNTAX_IDS } from '../../src/types';
import { jsonResponse } from '../fakes';
import { answerOf, lack, LOCAL } from './machines-fixtures.js';

// Settings › editor (#780): the format on save card over the one editor config, and what a save sends
const SAVED: EditorConfig = { ...EDITOR_DEFAULTS, languages: { python: { formatters: { ruff: { enabled: false, args: [], workspaces: 'all' } } } } };
const editorInfo = (editor: EditorConfig = SAVED): SettingsInfo => ({
  configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }],
  config: {
    auth: { github: 'cli' },
    comb: { prefix: 'HIVE', hiveSource: true, createIn: 'hive', sources: [], flows: [{ name: 'main', stages: [{ name: 'fila', from: {} }], transitions: [] }], commands: [], workspaces: [{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }, { name: 'web', path: '/web', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }] },
    logLevel: 'info', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, claudePlanSidebar: false, budget: {}, usageRules: [], commandSemaphores: [], accounts: {}, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], variables: {}, variableDefinitions: {}, shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS,
    editor,
    reviewer: REVIEWER_DEFAULTS, mcp: MCP_DEFAULTS,
  },
});
const ABSENT: InstallState = { state: 'absent' };
const INSTALLS = {
  servers: { ...Object.fromEntries(SERVER_IDS.map((id) => [id, ABSENT])), pyright: { state: 'installed', version: '1.2.3' }, gopls: { state: 'requires', tool: 'go' } },
  syntaxes: Object.fromEntries(SYNTAX_IDS.map((id) => [id, ABSENT])),
} as EditorInstalls;
const STATES = [{ id: 'ruff', found: ['hive'] }, { id: 'black', found: [] }];
const DEBIAN = 'wsl:Debian';
let machines: unknown = {};
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url === '/settings/editor/installs') return jsonResponse(INSTALLS);
  if (url === '/settings/editor/installs?machine=wsl%3ADebian') return jsonResponse({ servers: { ...INSTALLS.servers, pyright: ABSENT } });
  if (url === '/settings/formatters') return jsonResponse(STATES);
  if (url === '/machines') return jsonResponse(machines);
  return jsonResponse({});
});

beforeEach(() => { setLanguage('pt'); machines = {}; vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const openEditor = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
  const nav = within(screen.getByRole('navigation', { name: t('settings.nav') }));
  await user.click(nav.getByRole('button', { name: t('settings.section.editor') }));
};

test('the format on save switch reads the saved config, and the saved body carries the editor config with it turned off (#780)', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<Settings info={editorInfo()} onSaved={onSaved} />);
  await openEditor(user);
  const toggle = screen.getByRole('switch', { name: 'formatar ao salvar' });
  expect(toggle).toBeChecked();
  expect(screen.getByText(t('settings.format.onSaveHint'))).toBeInTheDocument();
  await user.click(toggle);
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  const [, init] = fetchMock.mock.calls.find(([url]) => url === '/settings') ?? [];
  const body = JSON.parse(String(init?.body)) as { editor: EditorConfig; workspaces: object[] };
  expect(body.editor).toEqual({ ...SAVED, formatOnSave: { enabled: false, workspaces: 'all' } });
  expect(body.workspaces.every((w) => !('format' in w))).toBe(true);
});

test('a saved scope naming a workspace the form removed stops the save on editor, naming it (#780)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo({ ...EDITOR_DEFAULTS, formatOnSave: { enabled: true, workspaces: ['ghost'] } })} onSaved={vi.fn()} />);
  await openEditor(user);
  await user.click(screen.getByRole('switch', { name: 'formatar ao salvar' }));
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  expect(await screen.findByText('formatar ao salvar: o workspace ghost não está mais em workspaces')).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith('/settings', expect.anything());
});

test('the card renders in English and in Portuguese (#780)', async () => {
  for (const [language, label] of [['en', 'format on save'], ['pt', 'formatar ao salvar']] as const) {
    setLanguage(language);
    const user = userEvent.setup();
    const { unmount } = render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
    await openEditor(user);
    expect(screen.getByRole('switch', { name: label })).toBeInTheDocument();
    unmount();
  }
});
test('format on save\'s chips set its workspaces; a list goes into the body (#780)', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<Settings info={editorInfo()} onSaved={onSaved} />);
  await openEditor(user);
  await user.click(screen.getByRole('button', { name: 'workspaces de formatar ao salvar' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'web' }));
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  const [, init] = fetchMock.mock.calls.find(([url]) => url === '/settings') ?? [];
  expect((JSON.parse(String(init?.body)) as { editor: EditorConfig }).editor.formatOnSave).toEqual({ enabled: true, workspaces: ['hive'] });
});

const firstLines = (list: ReturnType<typeof within>): (string | null | undefined)[] => list.getAllByRole('option').map((o: HTMLElement) => o.firstChild?.firstChild?.textContent);

test('the list filters by name, extension and server, accents aside; the toggle narrows to installed and attention; a row summarises and flags (#780)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  const list = within(screen.getByRole('listbox', { name: 'linguagens' }));
  expect(await list.findByText('pyright · ruff')).toBeInTheDocument();
  expect(within(list.getByRole('option', { name: /^Go/ })).getByText('requer go')).toBeInTheDocument();
  const filter = screen.getByRole('searchbox', { name: 'filtrar linguagens' });
  await user.type(filter, '.rs');
  expect(firstLines(list)).toEqual(['Rust']);
  await user.clear(filter);
  await user.type(filter, 'PYRÍGHT');
  expect(firstLines(list)).toEqual(['Python']);
  await user.clear(filter);
  await user.click(screen.getByRole('radio', { name: 'atenção · 1' }));
  expect(firstLines(list)).toEqual(['Go']);
  await user.click(screen.getByRole('radio', { name: 'instaladas' }));
  expect(firstLines(list)).toContain('Python');
  expect(firstLines(list)).not.toContain('Go');
});

test('a language\'s detail: syntax, server with its chips and install actions, formatters in try order with their detection (#780)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  await user.click(screen.getByRole('option', { name: /^Python/ }));
  const detail = within(screen.getByRole('region', { name: 'Python' }));
  expect(detail.getByText('vscode.python')).toBeInTheDocument();
  expect(await detail.findByText('instalado · v1.2.3')).toBeInTheDocument();
  // ruff is a formatter and a checker of Python (#782): the formatters' card comes first, the checkers' after
  expect(detail.getAllByRole('group').map((g) => g.getAttribute('aria-label')).slice(0, 2)).toEqual(['ruff', 'black']);
  expect(await within(detail.getAllByRole('group', { name: 'ruff' })[0]).findByText('encontrado em hive')).toHaveClass('text-working');
  expect(within(detail.getByRole('group', { name: 'black' })).getByText('não encontrado')).toBeInTheDocument();
  await user.click(detail.getByRole('button', { name: 'remover' }));
  expect(fetchMock).toHaveBeenCalledWith('/settings/editor/installs/server/pyright', expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'remove' }) }));
  await user.click(detail.getByRole('button', { name: '+ formatador personalizado' }));
  expect(detail.getAllByRole('group').map((g) => g.getAttribute('aria-label')).slice(0, 3)).toEqual(['formatador personalizado 1', 'ruff', 'black']);
  expect(detail.getByLabelText('extensões do formatador personalizado 1')).toHaveValue('.py, .pyi');
});

test('a server\'s chips and a formatter\'s switch and args go into the body as the editor config, a formatter back on its default left out (#780)', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<Settings info={editorInfo()} onSaved={onSaved} />);
  await openEditor(user);
  await user.click(screen.getByRole('option', { name: /^Python/ }));
  const detail = within(screen.getByRole('region', { name: 'Python' }));
  await user.click(detail.getByRole('button', { name: 'workspaces de pyright' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'todos os workspaces' }));
  await user.keyboard('{Escape}');
  expect(await detail.findByText('desligado em todos')).toBeInTheDocument();
  await user.click(detail.getAllByRole('switch', { name: 'usar ruff' })[0]); // the formatter's (the checker's follows it); SAVED has it off: back on its default
  await user.type(detail.getByLabelText('argumentos extras de black'), '-l 99');
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  const [, init] = fetchMock.mock.calls.find(([url]) => url === '/settings') ?? [];
  expect((JSON.parse(String(init?.body)) as { editor: EditorConfig }).editor.languages.python).toEqual({
    server: { workspaces: [] },
    formatters: { black: { enabled: true, args: ['-l', '99'], workspaces: 'all' } },
  });
});

test('a pick in the Settings search opens editor on that language (#780)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await user.type(screen.getByRole('combobox', { name: t('settings.search') }), 'pyright');
  await user.click(within(screen.getByRole('listbox', { name: t('settings.search') })).getByRole('option', { name: /pyright/ }));
  expect(screen.getByRole('region', { name: 'Python' })).toBeInTheDocument();
});

test('the editor bar\'s instalar opens Settings on editor with that language selected, the list filter clear (#780)', async () => {
  render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'go' }} onSaved={vi.fn()} />);
  expect(screen.getByRole('region', { name: 'Go' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: /^Go/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('searchbox', { name: 'filtrar linguagens' })).toHaveValue('');
});

test('a pick in the search while a filter hides the language clears the filter and selects it (#780)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  await user.type(screen.getByRole('searchbox', { name: 'filtrar linguagens' }), '.rs');
  await user.type(screen.getByRole('combobox', { name: t('settings.search') }), 'pyright');
  await user.click(within(screen.getByRole('listbox', { name: t('settings.search') })).getByRole('option', { name: /pyright/ }));
  expect(screen.getByRole('searchbox', { name: 'filtrar linguagens' })).toHaveValue('');
  expect(screen.getByRole('option', { name: /^Python/ })).toHaveAttribute('aria-selected', 'true');
});

const VIA_DEBIAN = 'pacote npm · em Debian';
const posted = (): unknown[] => fetchMock.mock.calls.filter(([url, init]) => url === '/settings/editor/installs/server/pyright' && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));

test('opened for a distro, the language\'s server has the distro\'s row under this computer\'s, with its own state and actions (#1347)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'python', machine: DEBIAN }} onSaved={vi.fn()} />);
  const detail = within(screen.getByRole('region', { name: 'Python' }));
  const row = within((await detail.findByText(VIA_DEBIAN)).closest('.rounded-md') as HTMLElement);
  expect(await row.findByText('não instalado')).toBeInTheDocument();
  expect(row.queryByRole('button', { name: 'workspaces de pyright' })).not.toBeInTheDocument();
  await user.click(row.getByRole('button', { name: 'instalar' }));
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: DEBIAN, state: { state: 'installing', percent: 40 } }));
  expect(row.getByText('instalando… 40%')).toBeInTheDocument();
  await user.click(row.getByRole('button', { name: 'cancelar' }));
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: DEBIAN, state: { state: 'failed', version: '1.2.3', step: 'npm install', log: 'E404' } }));
  await user.click(row.getByRole('button', { name: 'tentar de novo' }));
  await waitFor(() => expect(posted()).toEqual([{ action: 'install', machine: DEBIAN }, { action: 'cancel', machine: DEBIAN }, { action: 'install', machine: DEBIAN }]));
  expect(detail.getByText('instalado · v1.2.3')).toBeInTheDocument(); // this computer's row never moved
});

test('choosing another language drops the distro\'s row; Settings opened with no machine asks for no distro (#1347)', async () => {
  const user = userEvent.setup();
  const { unmount } = render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'python', machine: DEBIAN }} onSaved={vi.fn()} />);
  expect(await screen.findByText(VIA_DEBIAN)).toBeInTheDocument();
  await user.click(screen.getByRole('option', { name: /^Go/ }));
  await user.click(screen.getByRole('option', { name: /^Python/ }));
  expect(screen.queryByText(VIA_DEBIAN)).not.toBeInTheDocument();
  unmount();
  fetchMock.mockClear();
  render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'python' }} onSaved={vi.fn()} />);
  expect(await screen.findByText('instalado · v1.2.3')).toBeInTheDocument();
  expect(fetchMock.mock.calls.filter(([url]) => url.includes('machine='))).toEqual([]);
});

test('on a Windows without WSL or Git the languages card says what installing needs; with Git it does not (#1342)', async () => {
  const user = userEvent.setup();
  const without = answerOf([{ ...LOCAL, lacks: [lack('git')] }], { wsl: false, defaultDistro: undefined });
  machines = without;
  const { unmount } = render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  const languages = () => within(screen.getByRole('region', { name: t('settings.languages') }));
  expect(await languages().findByText('instalar precisa do Git for Windows, que traz o unzip e o tar:')).toBeInTheDocument();
  expect(languages().getByRole('link', { name: 'gitforwindows.org' })).toBeInTheDocument();
  unmount();
  machines = { ...without, machines: [LOCAL] };
  fetchMock.mockClear();
  render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/machines/local/installs')).toBe(true)); // read after the machines answered
  expect(languages().queryByRole('link', { name: 'gitforwindows.org' })).not.toBeInTheDocument();
});
