import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { emitEditorInstall } from '@/lib/editor-install-events';
import type { EditorConfig, EditorInstalls, InstallState, MachineId, SettingsInfo } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, AGENT_TIERS_DEFAULT, EDITOR_DEFAULTS, REVIEWER_DEFAULTS, MCP_DEFAULTS, SERVER_IDS, SHUTDOWN_IDLE_DEFAULT, SYNTAX_IDS } from '../../src/types';
import { jsonResponse } from '../fakes';
import { serversOf } from './language-machines-fixtures';
import { type Answers, answerOf, lack, LOCAL, serve, UBUNTU } from './machines-fixtures';

// Settings › editor (#780): the format on save card over the one editor config, and what a save sends
const SAVED: EditorConfig = { ...EDITOR_DEFAULTS, languages: { python: { formatters: { ruff: { enabled: false, args: [], workspaces: 'all' } } } } };
const editorInfo = (editor: EditorConfig = SAVED): SettingsInfo => ({
  configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }],
  config: {
    auth: { github: 'cli' },
    comb: { prefix: 'HIVE', hiveSource: true, createIn: 'hive', sources: [], flows: [{ name: 'main', stages: [{ name: 'fila', from: {} }], transitions: [] }], commands: [], workspaces: [{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }, { name: 'web', path: '/web', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }] },
    logLevel: 'info', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, claudePlanSidebar: false, keepDeletedOut: true, linuxStallLimit: 10, budget: {}, usageRules: [], commandSemaphores: [], accounts: {}, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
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

test('on a Windows without WSL or Git the languages card says what installing needs; with Git it does not (#1342)', async () => {
  const user = userEvent.setup();
  const without = answerOf([{ ...LOCAL, lacks: [lack('git')] }], { wsl: false, defaultDistro: undefined });
  machines = without;
  const { unmount } = render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  const languages = () => within(screen.getByRole('region', { name: t('settings.languages') }));
  expect(await languages().findByText('os servidores que vêm do npm e do go precisam do Git for Windows:')).toBeInTheDocument();
  expect(languages().getByRole('link', { name: 'gitforwindows.org' })).toBeInTheDocument();
  unmount();
  machines = { ...without, machines: [LOCAL] };
  fetchMock.mockClear();
  render(<Settings info={editorInfo()} onSaved={vi.fn()} />);
  await openEditor(user);
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/machines/local/installs')).toBe(true)); // read after the machines answered
  expect(languages().queryByRole('link', { name: 'gitforwindows.org' })).not.toBeInTheDocument();
});

const DEBIAN = 'wsl:Debian';
const posted = (): unknown[] => fetchMock.mock.calls.filter(([url, init]) => url === '/settings/editor/installs/server/pyright' && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));

test('opened for a distro no saved workspace uses, the language\'s server has the distro\'s line, with its own state and actions (#1347, #1350)', async () => {
  const user = userEvent.setup();
  render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'python', machine: DEBIAN }} onSaved={vi.fn()} />);
  const list = within(screen.getByRole('list', { name: 'pyright em cada máquina' }));
  await user.click(await list.findByRole('button', { name: 'instalar pyright em Debian' }));
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: DEBIAN, state: { state: 'installing', percent: 40 } }));
  expect(list.getByText('instalando… 40%')).toBeInTheDocument();
  await user.click(list.getByRole('button', { name: 'cancelar pyright em Debian' }));
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: DEBIAN, state: { state: 'failed', version: '1.2.3', step: 'npm install', log: 'E404' } }));
  await user.click(list.getByRole('button', { name: 'tentar de novo pyright em Debian' }));
  await waitFor(() => expect(posted()).toEqual([{ action: 'install', machine: DEBIAN }, { action: 'cancel', machine: DEBIAN }, { action: 'install', machine: DEBIAN }]));
  expect(list.getByText('instalado · v1.2.3')).toBeInTheDocument(); // this computer's line never moved
});

test('choosing another language drops the distro\'s line; Settings opened with no machine asks for no distro (#1347)', async () => {
  const user = userEvent.setup();
  const { unmount } = render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'python', machine: DEBIAN }} onSaved={vi.fn()} />);
  expect(await screen.findByRole('button', { name: 'instalar pyright em Debian' })).toBeInTheDocument();
  await user.click(screen.getByRole('option', { name: /^Go/ }));
  await user.click(screen.getByRole('option', { name: /^Python/ }));
  expect(screen.queryByRole('list', { name: 'pyright em cada máquina' })).not.toBeInTheDocument();
  unmount();
  fetchMock.mockClear();
  render(<Settings info={editorInfo()} view={{ section: 'editor', language: 'python' }} onSaved={vi.fn()} />);
  expect(await screen.findByText('instalado · v1.2.3')).toBeInTheDocument();
  expect(fetchMock.mock.calls.filter(([url]) => url.includes('machine='))).toEqual([]);
});

// #1350: the languages card with the workspaces on several machines
const HERE = 'GET /settings/editor/installs';
const THERE = `${HERE}?machine=wsl%3AUbuntu-24.04`;
const DONE: InstallState = { state: 'installed', version: '1.2.3' };
const infoOn = (...machines: MachineId[]): SettingsInfo => {
  const info = editorInfo();
  const [first] = info.config!.comb.workspaces;
  return { ...info, config: { ...info.config!, comb: { ...info.config!.comb, workspaces: machines.map((machine, at) => ({ ...first, name: `w${at}`, machine })) } } };
};
const openOn = (answers: Answers, ...machines: MachineId[]) => {
  const user = userEvent.setup();
  const served = serve({ [HERE]: { body: INSTALLS }, [THERE]: { body: { servers: serversOf() } }, 'GET /machines': { body: answerOf([LOCAL, UBUNTU]) }, ...answers });
  render(<Settings info={infoOn(...machines)} view={{ section: 'editor' }} onSaved={vi.fn()} />); // at once: the workspaces section asks for the machines
  return { user, ...served };
};
const summary = (language: RegExp) => screen.getByRole('option', { name: language });

test('two machines: a line on each, the per-machine hint, and an install that names the distro (#1350)', async () => {
  const { user, asked, bodies } = openOn({}, 'local', 'wsl:Ubuntu-24.04');
  await user.click(summary(/^Python/));
  const list = within(await screen.findByRole('list', { name: 'pyright em cada máquina' }));
  expect(await list.findByText('instalado · v1.2.3')).toBeInTheDocument();
  await user.click(await list.findByRole('button', { name: 'instalar pyright em Ubuntu-24.04' }));
  expect(asked.at(-1)).toBe('POST /settings/editor/installs/server/pyright');
  expect(bodies.at(-1)).toEqual({ action: 'install', machine: 'wsl:Ubuntu-24.04' });
  expect(screen.getByText(/um language server se instala em cada máquina/)).toBeInTheDocument();
  expect(screen.getByText('vscode.python')).toBeInTheDocument();
});

test('the list says where a server is when the machines differ, and names what it read when one is not (#1350)', async () => {
  const { user } = openOn({ [THERE]: { body: { servers: serversOf({ gopls: DONE }) } } }, 'local', 'wsl:Ubuntu-24.04');
  await waitFor(() => expect(summary(/^Python/)).toHaveTextContent('pyright só no Windows'));
  expect(summary(/^Go/)).toHaveTextContent('gopls só em Ubuntu-24.04');
  expect(summary(/^Go/)).toHaveTextContent('requer go');
  expect(within(summary(/^Go/)).getByTitle('gopls só em Ubuntu-24.04')).toBeInTheDocument();
  expect(summary(/^Rust/)).toHaveTextContent('nada instalado');
  await user.click(screen.getByRole('radio', { name: 'instaladas' }));
  expect(summary(/^Go/)).toBeInTheDocument();
});

test('three machines count, and a stopped one is left out (#1350)', async () => {
  const debian = `${HERE}?machine=wsl%3ADebian`;
  const stopped = { status: 409, body: { error: 'x', reason: 'stopped' } };
  const both = { [THERE]: { body: { servers: serversOf({ pyright: DONE }) } } };
  openOn({ ...both, [debian]: { body: { servers: serversOf() } } }, 'local', 'wsl:Ubuntu-24.04', 'wsl:Debian');
  await waitFor(() => expect(summary(/^Python/)).toHaveTextContent('pyright em 2 de 3'));
  cleanup();
  openOn({ [THERE]: stopped }, 'local', 'wsl:Ubuntu-24.04');
  await waitFor(() => expect(summary(/^Rust/)).toHaveTextContent('nada instalado no Windows'));
  expect(summary(/^Python/)).toHaveTextContent(/pyright$/);
});

test('one machine draws today\'s rows: this computer, or a distro with its own servers (#1350)', async () => {
  const local = openOn({}, 'local', 'local');
  await local.user.click(summary(/^Python/));
  expect(await screen.findByText('instalado · v1.2.3')).toBeInTheDocument();
  expect(screen.queryByRole('list', { name: /em cada máquina/ })).not.toBeInTheDocument();
  cleanup();
  const distro = openOn({ [THERE]: { body: { servers: serversOf({ pyright: { ...DONE, version: '9.9.9' } }) } } }, 'wsl:Ubuntu-24.04');
  await distro.user.click(summary(/^Python/));
  expect(await screen.findByText('instalado · v9.9.9')).toBeInTheDocument();
  expect(screen.getByText(/instalar vale para o Hive todo/)).toBeInTheDocument();
  await distro.user.click(within(screen.getByRole('region', { name: 'Python' })).getAllByRole('button', { name: 'remover' })[0]);
  expect(distro.bodies.at(-1)).toEqual({ action: 'remove', machine: 'wsl:Ubuntu-24.04' });
});

const REFUSED = (reason: string) => ({ status: 409, body: { error: 'x', reason } });

test('a stopped distro is said once above the list; check again reads it, and the line goes when it answers (#1350)', async () => {
  const answers: Answers = { [THERE]: REFUSED('stopped') };
  const user = userEvent.setup();
  const all: Answers = { [HERE]: { body: INSTALLS }, 'GET /machines': { body: answerOf([LOCAL, UBUNTU]) }, ...answers };
  const { asked } = serve(all);
  render(<Settings info={infoOn('local', 'wsl:Ubuntu-24.04')} onSaved={vi.fn()} />);
  await openEditor(user);
  const text = /Ubuntu-24.04 está parada, então o Hive não sabe quais language servers ela tem: rode wsl -d Ubuntu-24.04 no Windows/;
  expect(await screen.findByText(text)).toBeInTheDocument();
  let answer: (reply: { body: unknown }) => void = () => undefined;
  all[THERE] = new Promise((resolve) => { answer = resolve; });
  await user.click(screen.getByRole('button', { name: 'verificar de novo' }));
  const button = screen.getByRole('button', { name: 'verificando…' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveFocus();
  await user.click(button);
  expect(asked.filter((route) => route === THERE)).toHaveLength(2);
  expect(asked).not.toContain('POST /tools/check');
  answer({ body: { servers: serversOf() } });
  await waitFor(() => expect(screen.queryByText(text)).not.toBeInTheDocument());
});

test('without Node the banner leads to the machines card; another reason is named (#1350)', async () => {
  const { user } = openOn({ [THERE]: REFUSED('node_old') }, 'local', 'wsl:Ubuntu-24.04');
  expect(await screen.findByText(/falta o Node 24 ou mais novo em Ubuntu-24.04, então o Hive não lê nem instala language servers nela:/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'como instalar' }));
  expect(screen.getByRole('heading', { level: 1, name: t('settings.section.execution') })).toBeInTheDocument();
  cleanup();
  openOn({ [THERE]: REFUSED('helper_failed') }, 'local', 'wsl:Ubuntu-24.04');
  expect(await screen.findByText(/não foi possível alcançar Ubuntu-24.04 \(helper_failed\)/)).toBeInTheDocument();
});

test('a stopped distro that is the only machine keeps today\'s rows under its banner, and claims nothing (#1350)', async () => {
  const { user } = openOn({ [THERE]: REFUSED('stopped') }, 'wsl:Ubuntu-24.04');
  expect(await screen.findByText(/Ubuntu-24.04 está parada/)).toBeInTheDocument();
  await user.click(summary(/^Rust/));
  expect(summary(/^Rust/)).toHaveTextContent('—');
  expect(screen.queryByRole('list', { name: /em cada máquina/ })).not.toBeInTheDocument();
});

test('a Windows without Git for Windows says so above the list, with install only through winget (#1350)', async () => {
  const noGit = { ...LOCAL, lacks: [lack('git')] };
  const GIT = /no Windows, os servidores que vêm do npm e do go precisam do Git for Windows:/;
  const { user } = openOn({ 'GET /machines': { body: answerOf([noGit, UBUNTU]) } }, 'local', 'wsl:Ubuntu-24.04');
  const line = within((await screen.findByText(GIT)).closest('p')!);
  expect(line.getByRole('link', { name: 'gitforwindows.org' })).toHaveAttribute('href', 'https://gitforwindows.org');
  await user.click(summary(/^Rust/));
  expect(await screen.findByRole('button', { name: 'instalar rust-analyzer no Windows' })).toBeEnabled(); // it only unpacks (#1349)
  expect(screen.getByRole('button', { name: 'instalar rust-analyzer em Ubuntu-24.04' })).toBeEnabled();
  await user.click(summary(/^TypeScript/));
  expect(await screen.findByRole('button', { name: 'instalar typescript-language-server no Windows' })).toBeDisabled();
  await user.click(line.getByRole('button', { name: 'instalar' }));
  expect(screen.getByRole('heading', { level: 1, name: t('settings.section.execution') })).toBeInTheDocument();
  cleanup();
  openOn({ 'GET /machines': { body: answerOf([noGit, UBUNTU], { winget: false }) } }, 'local', 'wsl:Ubuntu-24.04');
  expect(within((await screen.findByText(GIT)).closest('p')!).queryByRole('button')).not.toBeInTheDocument();
  cleanup();
  // a git the shell lacks is another page, and the server refuses no install for it
  const otherGit = { ...LOCAL, lacks: [{ ...lack('git'), url: 'https://git-scm.com' }] };
  openOn({ 'GET /machines': { body: answerOf([otherGit, UBUNTU]) } }, 'local', 'wsl:Ubuntu-24.04');
  await waitFor(() => expect(summary(/^Python/)).toHaveTextContent('pyright só no Windows'));
  expect(screen.queryByText(GIT)).not.toBeInTheDocument();
});

test('the card with several machines reads in English (#1350)', async () => {
  setLanguage('en');
  const { user } = openOn({ [THERE]: REFUSED('stopped') }, 'local', 'wsl:Ubuntu-24.04');
  expect(await screen.findByText(/Ubuntu-24.04 is stopped, so the Hive does not know which language servers it has: run wsl -d Ubuntu-24.04 on Windows/)).toBeInTheDocument();
  await user.click(summary(/^Rust/));
  expect(summary(/^Rust/)).toHaveTextContent('nothing installed on Windows');
  expect(screen.getByText('distro stopped')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'install rust-analyzer on Windows' })).toBeInTheDocument();
});

test('one Git line at most: none for a lone Windows with WSL, and without WSL the one that installs it there (#1342, #1350)', async () => {
  const noGit = { ...LOCAL, lacks: [lack('git')] };
  const lines = () => screen.queryAllByRole('link', { name: 'gitforwindows.org' });
  const alone = openOn({ 'GET /machines': { body: answerOf([noGit, UBUNTU]) } }, 'local');
  await waitFor(() => expect(alone.asked).toContain('GET /machines/local/installs')); // read after the machines answered
  expect(lines()).toHaveLength(0);
  cleanup();
  // a distro still saved after WSL went
  openOn({ [THERE]: REFUSED('distro_missing'), 'GET /machines': { body: answerOf([noGit], { wsl: false, defaultDistro: undefined }) } }, 'local', 'wsl:Ubuntu-24.04');
  expect(await screen.findByText('os servidores que vêm do npm e do go precisam do Git for Windows:')).toBeInTheDocument();
  expect(lines()).toHaveLength(1);
});

test('the banner says where the distro\'s Node is; check again after a failure asks for it again (#1314)', async () => {
  openOn({ [THERE]: REFUSED('node_downloading') }, 'local', 'wsl:Ubuntu-24.04');
  const coming = await screen.findByText(/o Hive está baixando o Node para Ubuntu-24.04: as tarefas iniciam quando terminar/);
  expect(coming.closest('p')?.querySelector('svg')).toBeNull();
  cleanup();
  const { user, asked, bodies } = openOn({ [THERE]: REFUSED('node_failed') }, 'local', 'wsl:Ubuntu-24.04');
  const failed = await screen.findByText(/não foi possível baixar o Node para Ubuntu-24.04: verifique de novo ou instale o Node 24 nela/);
  expect(failed.closest('p')?.querySelector('svg')).not.toBeNull();
  await user.click(screen.getByRole('button', { name: 'verificar de novo' }));
  await waitFor(() => expect(asked.filter((route) => route === THERE)).toHaveLength(2));
  expect(bodies[asked.indexOf('POST /tools/check')]).toEqual({ machine: 'wsl:Ubuntu-24.04' });
  cleanup();
  // the Hive's Node does not run there: the store remembers the distro's own reason, which a read alone would hear again
  const old = openOn({ [THERE]: REFUSED('node_old') }, 'local', 'wsl:Ubuntu-24.04');
  await old.user.click(await screen.findByRole('button', { name: 'verificar de novo' }));
  await waitFor(() => expect(old.asked).toContain('POST /tools/check'));
});
