import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { GIT_FOR_WINDOWS_URL } from '../../src/git-for-windows';
import type { MachineStatus, SettingsInfo } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, AGENT_TIERS_DEFAULT, EDITOR_DEFAULTS, REVIEWER_DEFAULTS, MCP_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { toast } from '@/lib/toast';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

// Settings › workspaces: the WSL switch beside the folder and the lines under them (#1327), over the machines' lines of #1324 and #1330
const ws = (name: string, machine: string, path = `/${name}`) => ({ name, path, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree' as const, machine, color: '#a1b2c3' });

const infoWith = (workspaces: ReturnType<typeof ws>[]): SettingsInfo => ({
  configured: true, home: '/home', language: 'en', tools: [], agents: [{ agent: 'claude', available: true }],
  config: {
    auth: { github: 'cli' },
    comb: { prefix: 'HIVE', hiveSource: true, createIn: 'hive', sources: [], flows: [{ name: 'main', stages: [{ name: 'queue', from: {} }], transitions: [] }], commands: [], workspaces },
    logLevel: 'info', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, claudePlanSidebar: false, keepDeletedOut: true, budget: {}, usageRules: [], commandSemaphores: [], accounts: {}, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], variables: {}, variableDefinitions: {}, shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: EDITOR_DEFAULTS, reviewer: REVIEWER_DEFAULTS, mcp: MCP_DEFAULTS,
  },
});

const LOCAL: MachineStatus = { id: 'local', status: 'ready', used: true, lacks: [] };
const readyDistro = (extra: Partial<MachineStatus> = {}): MachineStatus => ({
  id: 'wsl:Ubuntu', status: 'ready', used: true, lacks: [], tools: [{ tool: 'gh', available: true }],
  agents: [{ agent: 'claude', available: true }], logins: { claude: { loggedIn: true }, gh: { loggedIn: true } }, ...extra,
});
const DEBIAN: MachineStatus = { ...readyDistro({ used: false }), id: 'wsl:Debian' };
const lack = (what: 'claude' | 'codex' | 'git', kind: 'install' | 'login', level: 'blocking' | 'optional' = 'blocking'): MachineStatus['lacks'][number] => ({ what, kind, level, url: 'https://example.com' });
const CODEX_ALONE: MachineStatus['agents'] = [{ agent: 'claude', available: false }, { agent: 'codex', available: true }, { agent: 'copilot', available: false }];
const NO_GIT: MachineStatus = { ...LOCAL, lacks: [lack('git', 'install', 'optional')] };
const withWsl = (...list: MachineStatus[]) => ({ machines: list, wsl: true, defaultDistro: 'Debian' }); // never the first listed: a guess would show

const UNC = '\\\\wsl.localhost\\Ubuntu\\home\\me\\api';
let machines: unknown;
let machinesStatus = 200;
let gate: Promise<void> | undefined; // holds GET /machines back
let checked: { status: number; body: unknown } = { status: 200, body: {} };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = String(input);
  if (url === '/tools/check') return json(checked.body, checked.status);
  if (url === '/machines') { await gate; return json(machines, machinesStatus); }
  if (url === '/machines/wsl%3AUbuntu/installs') return json({ installs: [{ tool: 'node', url: 'https://nodejs.org', command: 'sudo apt install -y nodejs' }] });
  return json(url.endsWith('/holdings') ? { activities: [], worktrees: [], branches: [], tasks: [], running: false } : {});
});
beforeEach(() => {
  setLanguage('en'); machines = withWsl(LOCAL, readyDistro(), DEBIAN); machinesStatus = 200; gate = undefined;
  vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); vi.mocked(toast.error).mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const openWorkspaces = (user: UserEvent) => user.click(screen.getByRole('button', { name: t('settings.section.workspaces') }));
const folder = (n = 2) => screen.getByLabelText(`${t('settings.workspaces.path')} ${n}`);
const nameField = (n = 2) => screen.getByLabelText(`${t('settings.workspaces.name')} ${n}`);
const card = (n = 2) => folder(n).closest('section')!;
const toggle = (n = 2) => within(card(n)).getByRole('switch', { name: /(runs in|roda no) WSL$/ });
const line = (n = 2) => within(card(n)).getByRole('status');
const saveButton = () => screen.getByRole('button', { name: t('settings.save') });
const checks = () => fetchMock.mock.calls.filter(([url]) => url === '/tools/check').map(([, init]) => JSON.parse(String(init?.body)) as unknown);
const posted = () => {
  const [, init] = fetchMock.mock.calls.find(([url]) => url === '/settings')!;
  return (JSON.parse(String(init?.body)) as { workspaces: { machine?: string; path: string }[] }).workspaces;
};

async function openSaved(saved = [ws('hive', 'wsl:Ubuntu')], onSaved = vi.fn()): Promise<UserEvent> {
  const user = userEvent.setup();
  render(<Settings info={infoWith(saved)} onSaved={onSaved} />);
  await openWorkspaces(user);
  return user;
}
// A saved workspace on Windows, then a new card; waits for the switch, so for the facts
async function openNew(onSaved = vi.fn()): Promise<UserEvent> {
  const user = await openSaved([ws('hive', 'local', 'C:\\dev\\hive')], onSaved);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  await waitFor(() => expect(toggle()).toBeInTheDocument());
  return user;
}
async function paste(user: UserEvent, text: string, n = 2): Promise<void> {
  await user.clear(folder(n));
  await user.click(folder(n));
  await user.paste(text);
}
async function saveAs(user: UserEvent, name: string, onSaved: ReturnType<typeof vi.fn>): Promise<void> {
  await user.type(nameField(), name);
  await user.click(saveButton());
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
}

test('pasting a WSL UNC path turns the switch on, names the distro and leaves the distro\'s path, kept by an edit and a blur', async () => {
  const onSaved = vi.fn();
  const user = await openNew(onSaved);
  expect(folder()).toHaveAttribute('placeholder', 'C:\\path\\to\\repo');
  await paste(user, UNC);
  expect(folder()).toHaveValue('/home/me/api'); // no blur yet
  expect(toggle()).toBeChecked();
  expect(line()).toHaveTextContent('the folder is inside Ubuntu: the Hive keeps the distro\'s path');
  await user.type(folder(), '2');
  await user.tab();
  expect(folder()).toHaveValue('/home/me/api2');
  expect(line()).toHaveTextContent('the folder is inside Ubuntu');
  await saveAs(user, 'api', onSaved);
  expect(posted()[1]).toMatchObject({ machine: 'wsl:Ubuntu', path: '/home/me/api2' });
});

test('typing a Windows path turns the switch off as it is typed and holds it off', async () => {
  const onSaved = vi.fn();
  const user = await openNew(onSaved);
  await paste(user, UNC);
  await user.clear(folder());
  await user.type(folder(), 'C:\\dev\\api');
  expect(toggle()).not.toBeChecked();
  expect(line()).toHaveTextContent('runs on Windows');
  await user.tab();
  expect(toggle()).not.toBeChecked();
  expect(toggle()).toBeDisabled();
  expect(toggle()).toHaveAttribute('title', 'a Windows folder runs on Windows');
  await saveAs(user, 'api', onSaved);
  expect(posted()[1]).toMatchObject({ machine: 'local', path: 'C:\\dev\\api' });
});

test('turned off on a distro\'s folder it writes the UNC path back and warns; run in WSL turns it on and takes the focus', async () => {
  const user = await openNew();
  await user.type(folder(), '/home/me/api');
  await user.tab();
  expect(line()).toHaveTextContent('the path does not say its distro: WSL\'s default is used, Debian');
  await user.click(toggle());
  expect(folder()).toHaveValue('\\\\wsl.localhost\\Debian\\home\\me\\api');
  expect(toggle()).not.toBeChecked();
  expect(line()).toHaveTextContent('Windows reads Linux\'s files over the network, and everything here gets slow: git, package installs, tests · run in WSL');
  await user.click(screen.getByRole('button', { name: 'run in WSL' }));
  expect(folder()).toHaveValue('/home/me/api');
  expect(toggle()).toBeChecked();
  expect(toggle()).toHaveFocus();
});

test('a folder turned off is saved on Windows with its UNC path', async () => {
  const onSaved = vi.fn();
  const user = await openNew(onSaved);
  await paste(user, UNC);
  await user.click(toggle());
  await saveAs(user, 'api', onSaved);
  expect(posted()[1]).toMatchObject({ machine: 'local', path: UNC });
});

test('a ~ folder cannot be turned off, and the switch says why', async () => {
  const user = await openNew();
  await user.type(folder(), '~/api');
  await user.tab();
  expect(toggle()).toBeChecked();
  expect(toggle()).toBeDisabled();
  expect(toggle()).toHaveAttribute('title', 'write the folder\'s whole path to turn it off');
});

test('an empty folder rests the save and says what to paste; the picker\'s half shows only in the viewer', async () => {
  const user = await openNew();
  expect(saveButton()).toBeDisabled();
  expect(line()).toHaveTextContent(/paste C:\\…, \\\\wsl\.localhost\\… or \/home\/…$/);
  await user.type(folder(), 'C:\\dev\\api');
  expect(saveButton()).toBeEnabled();
});

test('a distro that does not exist is named by the switch, rests the save and goes once the path is fixed', async () => {
  const user = await openNew();
  await paste(user, '\\\\wsl.localhost\\Arch\\home\\me');
  expect(within(card()).getByRole('alert')).toHaveTextContent('the distro Arch does not exist on this computer · correct the path or choose another folder · installed: Ubuntu, Debian');
  expect(toggle()).toBeChecked();
  expect(toggle()).toBeDisabled();
  expect(folder()).toHaveAttribute('aria-invalid', 'true');
  expect(saveButton()).toBeDisabled();
  await paste(user, UNC);
  expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
  expect(saveButton()).toBeEnabled();
});

test.each([
  ['\\\\wsl.localhost\\Ubuntu\\..\\etc', withWsl(LOCAL, readyDistro()), 'this path does not name a folder inside a distro'],
  ['/home/me', { machines: [LOCAL, readyDistro()], wsl: true }, 'the path does not say its distro, and WSL\'s default could not be read: use \\\\wsl.localhost\\<distro>\\…'],
])('the folder %s is refused with its line and rests the save', async (path, answer, text) => {
  machines = answer;
  const user = await openNew();
  await paste(user, path);
  expect(within(card()).getByRole('alert').textContent).toBe(text);
  expect(saveButton()).toBeDisabled();
});

test('a half-typed UNC path is not called wrong, and is placed when the field is left', async () => {
  const user = await openNew();
  await user.type(folder(), '\\\\wsl.localhost\\Ubu');
  expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
  expect(within(card()).queryByRole('status')).not.toBeInTheDocument();
  await user.type(folder(), 'ntu\\home\\me\\api');
  expect(folder()).toHaveValue(UNC);
  await user.tab();
  expect(folder()).toHaveValue('/home/me/api');
});

test('while a UNC path is typed the remotes are read with the path it has in the distro, never the UNC one', async () => {
  const user = await openNew();
  await user.type(folder(), UNC);
  const reads = fetchMock.mock.calls.map(([url]) => new URL(String(url), 'http://hive')).filter((url) => url.pathname === '/settings/remotes').map((url) => Object.fromEntries(url.searchParams));
  expect(reads).toContainEqual({ path: '/home/me/api', machine: 'wsl:Ubuntu' });
  expect(reads.filter(({ path, machine }) => machine !== 'local' && path!.startsWith('\\\\'))).toEqual([]);
});

test('a pick places its folder, names an unnamed row and keeps an edit made while the dialog was open', async () => {
  let picked: (path: string) => void = () => {};
  vi.stubGlobal('hive', { chooseFolder: () => new Promise<string>((resolve) => { picked = resolve; }) });
  const user = await openNew();
  expect(line()).toHaveTextContent('· to find a distro in Choose…, open Linux in the sidebar');
  const choose = within(card()).getByRole('button', { name: t('settings.workspaces.choose') });
  expect(choose).toHaveAttribute('title', t('settings.workspaces.wsl.choose'));
  await user.click(choose);
  await user.type(nameField(1), '2');
  picked(UNC);
  await waitFor(() => expect(folder()).toHaveValue('/home/me/api'));
  expect(nameField()).toHaveValue('api');
  expect(toggle()).toBeChecked();
  expect(nameField(1)).toHaveValue('hive2');
});

test('a paste before the machines answer is placed when they do, but not under the cursor', async () => {
  let answer: () => void = () => {};
  gate = new Promise((resolve) => { answer = resolve; });
  const user = await openSaved([ws('hive', 'local', 'C:\\dev\\hive')]);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  await paste(user, UNC, 2);
  await paste(user, UNC, 3);
  answer();
  await waitFor(() => expect(folder(2)).toHaveValue('/home/me/api'));
  expect(folder(3)).toHaveValue(UNC); // it has the focus
  await user.tab();
  expect(folder(3)).toHaveValue('/home/me/api');
});

test('with the machines\' read failed there is no switch, and a UNC folder is sent with no machine', async () => {
  machinesStatus = 500;
  const onSaved = vi.fn();
  const user = await openSaved([ws('hive', 'local')], onSaved);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  await paste(user, UNC);
  await saveAs(user, 'api', onSaved);
  expect(screen.queryByRole('switch', { name: /WSL/ })).not.toBeInTheDocument();
  expect(posted()[1]!.path).toBe(UNC);
  expect(posted()[1]).not.toHaveProperty('machine');
});

test('a saved workspace\'s switch is locked, a rename does not unlock it, and another machine\'s folder is refused', async () => {
  const user = await openSaved();
  await waitFor(() => expect(toggle(1)).toBeChecked());
  expect(toggle(1)).toHaveAttribute('title', t('settings.workspaces.machineLocked'));
  await user.type(nameField(1), '2');
  expect(toggle(1)).toBeDisabled();
  await paste(user, 'C:\\dev\\api', 1);
  expect(within(card(1)).getByRole('alert')).toHaveTextContent('a saved workspace cannot move to another machine, and this one runs on Ubuntu: choose a folder there, or create another workspace for this one');
  expect(toggle(1)).toBeChecked();
  expect(saveButton()).toBeDisabled();
  await paste(user, '/home/me/web', 1);
  expect(saveButton()).toBeEnabled();
});

test('a workspace saved on Windows refuses a distro\'s folder', async () => {
  const user = await openSaved([ws('hive', 'local', 'C:\\dev\\hive')]);
  await waitFor(() => expect(toggle(1)).toBeDisabled());
  await paste(user, UNC, 1);
  expect(within(card(1)).getByRole('alert')).toHaveTextContent('and this one runs on Windows: choose a folder there');
});

test('a workspace saved on a distro that is not listed keeps its locked switch, shows it was not found and saves unchanged', async () => {
  const onSaved = vi.fn();
  const user = await openSaved([ws('hive', 'wsl:Gone')], onSaved);
  await waitFor(() => expect(line(1)).toHaveTextContent('Gone (not found)'));
  expect(toggle(1)).toBeChecked();
  expect(toggle(1)).toBeDisabled();
  await user.type(nameField(1), '2'); // a change, so the save is enabled
  await user.click(saveButton());
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(posted()).toMatchObject([{ machine: 'wsl:Gone', path: '/hive' }]);
});

test('on Windows without Git a new, a turned-off and a saved card say so with the link, and it still saves', async () => {
  machines = withWsl(NO_GIT, readyDistro(), DEBIAN);
  const onSaved = vi.fn();
  const user = await openNew(onSaved);
  expect(line(1)).toHaveTextContent('runs on Windows and needs Git for Windows: gitforwindows.org');
  await paste(user, UNC);
  expect(card()).not.toHaveTextContent('Git for Windows');
  await user.click(toggle());
  expect(line()).toHaveTextContent('without WSL, it needs Git for Windows: gitforwindows.org');
  await paste(user, 'C:\\dev\\api');
  expect([...line().children].map((l) => l.textContent)).toEqual(['runs on Windows', 'needs Git for Windows: gitforwindows.org']);
  expect(within(line()).getByRole('link', { name: 'gitforwindows.org' })).toHaveAttribute('href', GIT_FOR_WINDOWS_URL);
  await saveAs(user, 'api', onSaved);
});

test.each<['en' | 'pt', Partial<MachineStatus>, string]>([
  ['en', { status: 'node_missing' }, 'Node 24 or later is missing in Ubuntu: no task starts here'],
  ['pt', { status: 'node_missing' }, 'falta o Node 24 ou mais novo em Ubuntu: nenhuma tarefa daqui inicia'],
  ['en', { status: 'node_old' }, 'Node 24 or later is missing in Ubuntu: no task starts here'],
  ['en', { status: 'stopped' }, 'Ubuntu is stopped: run wsl -d Ubuntu on Windows'],
  ['en', { status: 'helper_failed' }, 'Ubuntu cannot be reached (helper_failed)'],
  ['en', { agents: [{ agent: 'claude', available: false }], logins: {}, lacks: [lack('claude', 'install')] }, 'claude is not installed: install it inside Ubuntu'],
  ['en', { logins: { claude: { loggedIn: false } }, lacks: [lack('claude', 'login')] }, 'agent claude is not logged in on Ubuntu: run claude inside the distro and log in'],
  ['en', { lacks: [lack('codex', 'install')] }, 'codex is not installed: install it inside Ubuntu'],
  ['en', { tools: [{ tool: 'gh', available: false }] }, 'gh is missing or not logged in: install it and run gh auth login inside Ubuntu'],
  ['en', { logins: { gh: { loggedIn: false } } }, 'gh is missing or not logged in: install it and run gh auth login inside Ubuntu'],
  ['en', { status: 'node_downloading' }, 'the Hive is downloading Node for Ubuntu: tasks start when it finishes'],
  ['pt', { status: 'node_downloading' }, 'o Hive está baixando o Node para Ubuntu: as tarefas iniciam quando terminar'],
  ['en', { status: 'node_failed' }, 'Node could not be downloaded to Ubuntu: check again, or install Node 24 there · how to install'],
  ['en', { status: 'node_needed' }, 'the Hive brings its own Node to Ubuntu when a workspace uses it'],
  ['pt', { status: 'node_needed' }, 'o Hive leva o próprio Node para Ubuntu quando um workspace a usar'],
])('a distro line in %s for %j', async (lang, extra, text) => {
  machines = withWsl(LOCAL, readyDistro(extra));
  setLanguage(lang);
  await openSaved();
  expect(await within(card(1)).findByRole('status')).toHaveTextContent(text);
});

test.each<[string, MachineStatus]>([
  ['ready', readyDistro()],
  ['not read (#1324)', { id: 'wsl:Ubuntu', status: 'not_checked', used: false, lacks: [] }],
  ['used with codex alone, where stages run codex (#1330)', readyDistro({ agents: CODEX_ALONE, logins: { gh: { loggedIn: true } }, lacks: [lack('claude', 'install', 'optional')] })],
])('a saved card on a distro that is %s shows no line', async (_name, distro) => {
  machines = withWsl(LOCAL, distro);
  await openSaved();
  await waitFor(() => expect(toggle(1)).toBeInTheDocument());
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('a used distro that lacks two agents its stages run shows a line for each, in the order of the lacks (#1330)', async () => {
  machines = withWsl(LOCAL, readyDistro({ logins: { gh: { loggedIn: true } }, lacks: [lack('claude', 'install'), lack('codex', 'install')] }));
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  await openSaved();
  const status = await within(card(1)).findByRole('status');
  expect([...status.children].map((l) => l.textContent)).toEqual(['claude is not installed: install it inside Ubuntu', 'codex is not installed: install it inside Ubuntu']);
  expect(errors.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([]);
  errors.mockRestore();
});

test('a distro no workspace uses shows claude\'s line only when it has no agent at all (#1330)', async () => {
  const unused = { used: false, logins: { gh: { loggedIn: true } }, lacks: [lack('claude', 'install', 'optional')] };
  machines = withWsl(LOCAL, readyDistro({ ...unused, agents: [{ agent: 'claude', available: false }, { agent: 'codex', available: false }] }), { ...readyDistro({ ...unused, agents: CODEX_ALONE }), id: 'wsl:Debian' });
  const user = await openNew();
  await paste(user, UNC);
  expect(line()).toHaveTextContent('claude is not installed: install it inside Ubuntu');
  await paste(user, '\\\\wsl.localhost\\Debian\\home\\me');
  expect(line()).toHaveTextContent('the folder is inside Debian');
  expect(line()).not.toHaveTextContent('claude');
});

test('a distro without Node 24 offers how to install it beside its line, with the route\'s command', async () => {
  machines = withWsl(LOCAL, readyDistro({ status: 'node_old', used: false }), DEBIAN);
  const user = await openNew();
  await paste(user, UNC);
  await user.click(within(line()).getByRole('button', { name: 'how to install' }));
  expect(await within(line()).findByText('sudo apt install -y nodejs')).toBeInTheDocument();
  expect(saveButton()).toBeEnabled();
});

const UNREAD: MachineStatus = { id: 'wsl:Ubuntu', status: 'not_checked', used: false, lacks: [] };
const UNREAD_DEBIAN: MachineStatus = { ...UNREAD, id: 'wsl:Debian' };

test('a distro that was not read is read once its folder is left, never while it is typed (#1324)', async () => {
  machines = withWsl(LOCAL, UNREAD, UNREAD_DEBIAN);
  checked = { status: 200, body: withWsl(LOCAL, UNREAD, { ...DEBIAN, logins: { claude: { loggedIn: false } } }) };
  const user = await openNew();
  await user.type(folder(), '/home/me/api');
  expect(checks()).toEqual([]);
  await user.tab();
  await waitFor(() => expect(line()).toHaveTextContent('agent claude is not logged in on Debian'));
  expect(checks()).toEqual([{ machine: 'wsl:Debian' }]);
  checked = { status: 200, body: withWsl(LOCAL, readyDistro({ used: false, logins: { claude: { loggedIn: false } } }), UNREAD_DEBIAN) };
  await user.clear(folder());
  await user.type(folder(), UNC);
  expect(checks()).toHaveLength(1);
  await user.tab();
  await waitFor(() => expect(line()).toHaveTextContent('agent claude is not logged in on Ubuntu'));
  await user.click(folder());
  await user.tab();
  expect(checks()).toEqual([{ machine: 'wsl:Debian' }, { machine: 'wsl:Ubuntu' }]); // both are read by now
});

test('a failed read is a toast and is asked again on the next blur, and a distro that stopped since shows its line (#1324)', async () => {
  machines = withWsl(LOCAL, UNREAD, DEBIAN);
  checked = { status: 500, body: { error: 'boom' } };
  const user = await openNew();
  await paste(user, UNC);
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('settings.workspaces.machineCheckFailed')));
  checked = { status: 409, body: { error: 'Ubuntu is stopped', reason: 'stopped' } };
  await user.tab();
  await waitFor(() => expect(line()).toHaveTextContent('Ubuntu is stopped: run wsl -d Ubuntu on Windows'));
  expect(checks()).toHaveLength(2);
});

test('on macOS the card has no switch and no machine wording, and the save rests only while the folder is empty', async () => {
  machines = { machines: [LOCAL] };
  const onSaved = vi.fn();
  const user = await openSaved([ws('hive', 'local')], onSaved);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/machines'));
  expect(folder()).toHaveAttribute('placeholder', '/path/to/repo');
  expect(card()).not.toHaveTextContent(/WSL|Windows|distro/);
  expect(saveButton()).toBeDisabled();
  await user.type(folder(), '/api');
  await saveAs(user, 'api', onSaved);
  expect(card()).not.toHaveTextContent(/WSL|Windows|distro/);
  expect(posted()[1]).toMatchObject({ machine: 'local', path: '/api' });
});

test('on a Windows without WSL there is no switch, a distro\'s folder is refused and a drive\'s is saved', async () => {
  machines = { machines: [NO_GIT], wsl: false };
  const onSaved = vi.fn();
  const user = await openSaved([ws('hive', 'wsl:Ubuntu')], onSaved);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  await waitFor(() => expect(folder()).toHaveAttribute('placeholder', 'C:\\path\\to\\repo'));
  for (const n of [1, 2]) expect(card(n)).not.toHaveTextContent(/WSL|Ubuntu/);
  await user.type(folder(), '/api');
  await user.tab();
  expect(within(card()).getByRole('alert')).toHaveTextContent('this is not a Windows folder: use a path like C:\\dev\\api, or Choose…');
  expect(saveButton()).toBeDisabled();
  await paste(user, 'C:\\dev\\api');
  await saveAs(user, 'api', onSaved);
  expect(posted()).toMatchObject([{ machine: 'wsl:Ubuntu', path: '/hive' }, { machine: 'local', path: 'C:\\dev\\api' }]);
});

test('without WSL or Git, one line is over the cards and one in the new card, none in a saved one, and no save waits for it (#1342)', async () => {
  machines = { machines: [NO_GIT], wsl: false };
  const onSaved = vi.fn();
  const user = await openSaved([ws('hive', 'local', 'C:\\dev\\hive')], onSaved);
  const top = await screen.findByText('workspaces need Git for Windows, and no task starts without it:');
  expect(top.compareDocumentPosition(card(1)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') }));
  expect(within(card()).getByText('it needs Git for Windows, and no task starts here without it:')).toBeInTheDocument(); // the folder is still empty
  expect(card(1)).not.toHaveTextContent('Git for Windows');
  expect(folder()).not.toHaveAccessibleDescription(/Git for Windows/);
  await paste(user, 'C:\\dev\\api');
  await saveAs(user, 'api', onSaved);
});

test('with WSL, or with Git, no such line shows (#1342)', async () => {
  for (const answer of [withWsl(NO_GIT, readyDistro()), { machines: [LOCAL], wsl: false }]) {
    machines = answer;
    const user = userEvent.setup();
    const { unmount } = render(<Settings info={infoWith([ws('hive', 'local', 'C:\\dev\\hive')])} onSaved={vi.fn()} />);
    await openWorkspaces(user);
    await waitFor(() => expect(folder(1)).toHaveAttribute('placeholder', 'C:\\path\\to\\repo'));
    await user.click(screen.getByRole('button', { name: t('settings.workspaces.add') })); // a new card, where the line would be
    expect(screen.queryByText(t('settings.git.workspaces'))).not.toBeInTheDocument();
    expect(screen.queryByText(t('settings.git.card'))).not.toBeInTheDocument();
    unmount();
  }
});

test('a Node on its way is a note in the row, with no alert (#1314)', async () => {
  machines = withWsl(LOCAL, readyDistro({ status: 'node_downloading' }));
  await openSaved();
  expect((await within(card(1)).findByRole('status')).querySelector('svg')).toBeNull();
});
