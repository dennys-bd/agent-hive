import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import type { MachineStatus, SettingsInfo } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, AGENT_TIERS_DEFAULT, EDITOR_DEFAULTS, REVIEWER_DEFAULTS, MCP_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { toast } from '@/lib/toast';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

// Settings › workspaces › machine (#933): the field GET /machines gates, its saved lock and the chosen distro's problem lines.
const ws = (name: string, machine: string) => ({ name, path: `/${name}`, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree' as const, machine, color: '#a1b2c3' });
const infoWith = (workspaces: ReturnType<typeof ws>[]): SettingsInfo => ({
  configured: true, home: '/home', language: 'en', tools: [], agents: [{ agent: 'claude', available: true }],
  config: {
    auth: { github: 'cli' },
    comb: { prefix: 'HIVE', hiveSource: true, createIn: 'hive', sources: [], flows: [{ name: 'main', stages: [{ name: 'queue', from: {} }], transitions: [] }], commands: [], workspaces },
    logLevel: 'info', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, claudePlanSidebar: false, budget: {}, usageRules: [], commandSemaphores: [], accounts: {}, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], variables: {}, variableDefinitions: {}, shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: EDITOR_DEFAULTS, reviewer: REVIEWER_DEFAULTS, mcp: MCP_DEFAULTS,
  },
});

const LOCAL: MachineStatus = { id: 'local', status: 'ready', used: true, lacks: [] };
const readyDistro = (extra: Partial<MachineStatus> = {}): MachineStatus => ({
  id: 'wsl:Ubuntu', status: 'ready', used: true, lacks: [], tools: [{ tool: 'gh', available: true }],
  agents: [{ agent: 'claude', available: true }], logins: { claude: { loggedIn: true }, gh: { loggedIn: true } }, ...extra,
});
const lack = (what: 'claude' | 'codex', kind: 'install' | 'login', level: 'blocking' | 'optional' = 'blocking'): MachineStatus['lacks'][number] => ({ what, kind, level, url: 'https://example.com' });
const CODEX_ALONE: MachineStatus['agents'] = [{ agent: 'claude', available: false }, { agent: 'codex', available: true }, { agent: 'copilot', available: false }];
let machines: unknown = { machines: [LOCAL] };
let checked: { status: number; body: unknown } = { status: 200, body: {} };
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = String(input);
  if (url === '/tools/check') return new Response(JSON.stringify(checked.body), { status: checked.status, headers: { 'content-type': 'application/json' } });
  const body = url === '/machines' ? machines : url.endsWith('/holdings') ? { activities: [], worktrees: [], branches: [], tasks: [], running: false } : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
});

beforeEach(() => { setLanguage('en'); machines = { machines: [LOCAL] }; vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); vi.mocked(toast.error).mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const openWorkspaces = (user: UserEvent) => user.click(screen.getByRole('button', { name: t('settings.section.workspaces') }));
const field = () => screen.queryByRole('combobox', { name: t('settings.workspaces.machine') });
const postedMachines = () => {
  const [, init] = fetchMock.mock.calls.find(([url]) => url === '/settings')!;
  return (JSON.parse(String(init?.body)) as { workspaces: { machine: string }[] }).workspaces.map((w) => w.machine);
};

test('with only the local machine listed, or a failed read, the card has no machine field', async () => {
  const user = userEvent.setup();
  const { unmount } = render(<Settings info={infoWith([ws('hive', 'local')])} onSaved={vi.fn()} />);
  await openWorkspaces(user);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/machines'));
  expect(field()).not.toBeInTheDocument();
  unmount();
  machines = {}; // malformed answer
  render(<Settings info={infoWith([ws('hive', 'local')])} onSaved={vi.fn()} />);
  await openWorkspaces(user);
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === '/machines')).toHaveLength(2));
  expect(field()).not.toBeInTheDocument();
});

test('with a distro listed the select appears on a new workspace and saves the chosen distro', async () => {
  machines = { machines: [LOCAL, readyDistro()] };
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<Settings info={infoWith([ws('hive', 'local')])} onSaved={onSaved} />);
  await openWorkspaces(user);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  const selects = await screen.findAllByRole('combobox', { name: t('settings.workspaces.machine') });
  expect(selects[0]).toBeDisabled(); // saved
  await user.click(selects[1]!);
  await user.click(await screen.findByRole('option', { name: 'Ubuntu' }));
  await user.type(screen.getByLabelText(`${t('settings.workspaces.name')} 2`), 'web');
  await user.type(screen.getByLabelText(`${t('settings.workspaces.path')} 2`), '/web');
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(postedMachines()).toEqual(['local', 'wsl:Ubuntu']);
});

test('a saved workspace of a distro the list lacks keeps it selected as not found and saves it unchanged', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<Settings info={infoWith([ws('hive', 'wsl:Gone')])} onSaved={onSaved} />);
  await openWorkspaces(user);
  const select = await screen.findByRole('combobox', { name: t('settings.workspaces.machine') });
  expect(select).toHaveTextContent('Gone (not found)');
  expect(select).toBeDisabled();
  expect(screen.getByText(t('settings.workspaces.machineLocked'))).toBeInTheDocument();
  await user.type(screen.getByLabelText(`${t('settings.workspaces.path')} 1`), '2'); // a change, so the save is enabled
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(postedMachines()).toEqual(['wsl:Gone']);
});

test.each<['en' | 'pt', Partial<MachineStatus>, string]>([
  ['en', { status: 'node_missing' }, 'Node 24 or later is missing: install it inside Ubuntu'],
  ['pt', { status: 'node_missing' }, 'falta o Node 24 ou mais novo: instale-o dentro de Ubuntu'],
  ['en', { status: 'stopped' }, 'Ubuntu is stopped: run wsl -d Ubuntu on Windows'],
  ['en', { status: 'node_old' }, 'Node is older than 24: update it inside Ubuntu'],
  ['en', { status: 'helper_failed' }, 'Ubuntu cannot be reached (helper_failed)'],
  ['en', { agents: [{ agent: 'claude', available: false }], logins: {}, lacks: [lack('claude', 'install')] }, 'claude is not installed: install it inside Ubuntu'],
  ['en', { logins: { claude: { loggedIn: false } }, lacks: [lack('claude', 'login')] }, 'agent claude is not logged in on Ubuntu: run claude inside the distro and log in'],
  ['en', { lacks: [lack('codex', 'install')] }, 'codex is not installed: install it inside Ubuntu'],
  ['en', { tools: [{ tool: 'gh', available: false }] }, 'gh is missing or not logged in: install it and run gh auth login inside Ubuntu'],
  ['en', { logins: { gh: { loggedIn: false } } }, 'gh is missing or not logged in: install it and run gh auth login inside Ubuntu'],
])('a distro line in %s for %j', async (lang, extra, line) => {
  machines = { machines: [LOCAL, readyDistro(extra)] };
  setLanguage(lang);
  render(<Settings info={infoWith([ws('hive', 'wsl:Ubuntu')])} onSaved={vi.fn()} />);
  await userEvent.setup().click(screen.getByRole('button', { name: t('settings.section.workspaces') }));
  expect(await screen.findByRole('status')).toHaveTextContent(line);
});

test('a ready distro with nothing missing shows no line, and neither does the local machine', async () => {
  machines = { machines: [LOCAL, readyDistro()] };
  render(<Settings info={infoWith([ws('hive', 'wsl:Ubuntu')])} onSaved={vi.fn()} />);
  await userEvent.setup().click(screen.getByRole('button', { name: t('settings.section.workspaces') }));
  await screen.findByRole('combobox', { name: t('settings.workspaces.machine') });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('a used distro with codex alone, where stages run codex, shows no agent line (#1330)', async () => {
  machines = { machines: [LOCAL, readyDistro({ agents: CODEX_ALONE, logins: { gh: { loggedIn: true } }, lacks: [lack('claude', 'install', 'optional')] })] };
  render(<Settings info={infoWith([ws('hive', 'wsl:Ubuntu')])} onSaved={vi.fn()} />);
  await openWorkspaces(userEvent.setup());
  await screen.findByRole('combobox', { name: t('settings.workspaces.machine') });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('a used distro that lacks two agents its stages run shows a line for each, in the order of the lacks (#1330)', async () => {
  machines = { machines: [LOCAL, readyDistro({ logins: { gh: { loggedIn: true } }, lacks: [lack('claude', 'install'), lack('codex', 'install')] })] };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<Settings info={infoWith([ws('hive', 'wsl:Ubuntu')])} onSaved={vi.fn()} />);
  await openWorkspaces(userEvent.setup());
  const lines = await screen.findAllByRole('status');
  expect(lines.map((line) => line.textContent)).toEqual(['claude is not installed: install it inside Ubuntu', 'codex is not installed: install it inside Ubuntu']);
  expect(errors.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([]);
  errors.mockRestore();
});

test('a distro that was not read shows no line (#1324)', async () => {
  machines = { machines: [LOCAL, { id: 'wsl:Ubuntu', status: 'not_checked', used: false, lacks: [] }] };
  render(<Settings info={infoWith([ws('hive', 'wsl:Ubuntu')])} onSaved={vi.fn()} />);
  await userEvent.setup().click(screen.getByRole('button', { name: t('settings.section.workspaces') }));
  await screen.findByRole('combobox', { name: t('settings.workspaces.machine') });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

const UNREAD: MachineStatus = { id: 'wsl:Ubuntu', status: 'not_checked', used: false, lacks: [] };
const checks = () => fetchMock.mock.calls.filter(([url]) => url === '/tools/check').map(([, init]) => JSON.parse(String(init?.body)) as unknown);
async function pickUbuntu(): Promise<void> {
  const user = userEvent.setup();
  render(<Settings info={infoWith([ws('hive', 'local')])} onSaved={vi.fn()} />);
  await openWorkspaces(user);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  const selects = await screen.findAllByRole('combobox', { name: t('settings.workspaces.machine') });
  await user.click(selects[1]!);
  await user.click(await screen.findByRole('option', { name: 'Ubuntu' }));
}

test('picking a distro that was not read asks for its read once, then shows what it lacks (#1324)', async () => {
  machines = { machines: [LOCAL, UNREAD] };
  checked = { status: 200, body: { machines: [LOCAL, readyDistro({ used: false, logins: { claude: { loggedIn: false } } })] } };
  await pickUbuntu();
  expect(await screen.findByRole('status')).toHaveTextContent('agent claude is not logged in on Ubuntu');
  expect(checks()).toEqual([{ machine: 'wsl:Ubuntu' }]);
});

test('a distro no workspace uses shows claude\'s line only when it has no agent at all (#1330)', async () => {
  const unused = { used: false, logins: { gh: { loggedIn: true } } };
  machines = { machines: [LOCAL, readyDistro({ ...unused, agents: [{ agent: 'claude', available: false }, { agent: 'codex', available: false }], lacks: [lack('claude', 'install', 'optional')] })] };
  await pickUbuntu();
  expect(await screen.findByRole('status')).toHaveTextContent('claude is not installed: install it inside Ubuntu');
  cleanup();
  machines = { machines: [LOCAL, readyDistro({ ...unused, agents: CODEX_ALONE, lacks: [lack('claude', 'install', 'optional')] })] };
  await pickUbuntu();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('a distro started since the list was read is read when picked, after a check of another one (#1324)', async () => {
  const other: MachineStatus = { ...UNREAD, id: 'wsl:Debian' };
  machines = { machines: [LOCAL, { ...UNREAD, status: 'stopped' }, other] };
  checked = { status: 200, body: { machines: [LOCAL, UNREAD, { ...readyDistro({ used: false }), id: 'wsl:Debian' }] } };
  const user = userEvent.setup();
  render(<Settings info={infoWith([ws('hive', 'local')])} onSaved={vi.fn()} />);
  await openWorkspaces(user);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  for (const name of ['Debian', 'Ubuntu']) {
    const selects = await screen.findAllByRole('combobox', { name: t('settings.workspaces.machine') });
    await user.click(selects[1]!);
    await user.click(await screen.findByRole('option', { name }));
    await waitFor(() => expect(checks()).toContainEqual({ machine: `wsl:${name}` }));
  }
});

test('picking a distro already read asks for nothing (#1324)', async () => {
  machines = { machines: [LOCAL, readyDistro({ used: false, logins: { claude: { loggedIn: false } } })] };
  await pickUbuntu();
  await screen.findByRole('status');
  expect(checks()).toEqual([]);
});

test('a distro that stopped meanwhile shows its line and no toast (#1324)', async () => {
  machines = { machines: [LOCAL, UNREAD] };
  checked = { status: 409, body: { error: 'x', code: 'machine_unavailable', machine: 'wsl:Ubuntu', reason: 'stopped' } };
  await pickUbuntu();
  expect(await screen.findByRole('status')).toHaveTextContent('Ubuntu is stopped: run wsl -d Ubuntu on Windows');
  expect(toast.error).not.toHaveBeenCalled();
});

test.each([
  ['a refusal', { status: 500, body: { error: 'the server\'s words' } }],
  ['a malformed answer', { status: 200, body: {} }],
])('%s to the read is a toast in the page\'s words (#1324)', async (_name, answer) => {
  machines = { machines: [LOCAL, UNREAD] };
  checked = answer;
  await pickUbuntu();
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Unexpected error'));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
