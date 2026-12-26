import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AgentsCard } from '@/components/settings/AgentsCard';
import { setLanguage, t } from '@/i18n';
import { emitMachineInstall } from '@/lib/machine-events';
import { type MachinesRead, useMachines, type WingetJobs } from '@/lib/machines';
import { draftFrom } from '@/lib/settings-form';
import { ALL_AGENTS } from '../../src/agents';
import type { AgentAvailability, MachineStatus, UntrustedFolder } from '../../src/types';
import { type Answers, answerOf, lack, LOCAL, ONE_MACHINE, readOf, serve, UBUNTU } from './machines-fixtures';

beforeEach(() => setLanguage('pt'));
const section = (agent: string): HTMLElement => screen.getByRole('group', { name: agent });
const renderCard = (patch = {}, agents: readonly AgentAvailability[] = ALL_AGENTS, onChange = vi.fn(), read: MachinesRead = ONE_MACHINE, workspaces: { name: string; machine: string }[] = []) =>
  render(<AgentsCard draft={{ ...draftFrom(undefined), ...patch }} agents={agents} read={read} workspaces={workspaces} onChange={onChange} onOpenFlow={vi.fn()} />);

const FOLDER = '/a/repo';
const COPILOT_ON = { agentEnabled: { claude: true, codex: true, copilot: true } };
const HERE: UntrustedFolder = { machine: 'local', path: FOLDER };
const NO_COPILOT: AgentAvailability[] = [{ agent: 'claude', available: true }, { agent: 'codex', available: true }];
// GET /settings/copilot-trust's answer; renderCard passes no launchWorkspace, so it is the card's only fetch
const trustAnswer = (uncovered: readonly unknown[]) => vi.stubGlobal('fetch', vi.fn(async () =>
  new Response(JSON.stringify({ uncovered }), { status: 200, headers: { 'content-type': 'application/json' } })));
// one macrotask: the stubbed fetch's answer and its setState have landed, so an absent hint is absent for good
const settled = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));
afterEach(() => { vi.unstubAllGlobals(); });

test('one section per agent: the default carries padrão and a locked switch with its title; another offers tornar padrão, which sets it (#482)', () => {
  const onChange = vi.fn();
  renderCard({}, ALL_AGENTS, onChange);
  const claude = section('claude');
  expect(within(claude).getByText(t('settings.agents.default'))).toBeInTheDocument();
  expect(within(claude).getByText(t('settings.agents.installed'))).toBeInTheDocument();
  const locked = within(claude).getByRole('switch', { name: t('settings.agents.enabled.of', { agent: 'claude' }) });
  expect(locked).toBeChecked();
  expect(locked).toBeDisabled();
  expect(locked).toHaveAttribute('title', t('settings.agents.lockedDefault'));
  fireEvent.click(within(section('codex')).getByRole('button', { name: t('settings.agents.makeDefault') }));
  expect(onChange).toHaveBeenCalledWith({ defaultAgent: 'codex' });
});

test('turning an agent off sends agentEnabled; off, it hides tornar padrão, says why beside its name and its fields go inert (#482)', () => {
  const onChange = vi.fn();
  const { unmount } = renderCard({}, ALL_AGENTS, onChange);
  fireEvent.click(within(section('codex')).getByRole('switch', { name: t('settings.agents.enabled.of', { agent: 'codex' }) }));
  expect(onChange).toHaveBeenCalledWith({ agentEnabled: { claude: true, codex: false, copilot: false } });
  unmount();
  renderCard({ agentEnabled: { claude: true, codex: false, copilot: false } });
  const codex = section('codex');
  expect(within(codex).queryByRole('button', { name: t('settings.agents.makeDefault') })).not.toBeInTheDocument();
  expect(within(codex).getByText(t('settings.agents.disabled', { agent: 'codex' }))).toBeInTheDocument();
  expect(within(codex).getByLabelText(t('settings.agentArgs', { agent: 'codex' })).closest('[inert]')).not.toBeNull();
});

test('an agent off PATH reads não instalado, with a disabled unchecked switch, no fields and no tornar padrão; as the default it says so (#482)', () => {
  renderCard({}, [{ agent: 'claude', available: false }, { agent: 'codex', available: false }]);
  const codex = section('codex');
  expect(within(codex).getByText(t('settings.agents.missing', { agent: 'codex' }))).toBeInTheDocument();
  const off = within(codex).getByRole('switch', { name: t('settings.agents.enabled.of', { agent: 'codex' }) });
  expect(off).not.toBeChecked();
  expect(off).toBeDisabled();
  expect(within(codex).queryByLabelText(t('settings.agentArgs', { agent: 'codex' }))).not.toBeInTheDocument();
  expect(within(codex).queryByRole('button', { name: t('settings.agents.makeDefault') })).not.toBeInTheDocument();
  expect(within(section('claude')).getByText(`${t('settings.agents.missing', { agent: 'claude' })} · ${t('settings.agents.missingDefault')}`)).toBeInTheDocument();
});

test('each installed agent has its model field and its arguments field, mono with nenhum; editing the arguments sends its text (#482, #924)', () => {
  const onChange = vi.fn();
  renderCard({}, ALL_AGENTS, onChange);
  for (const agent of ['claude', 'codex']) {
    expect(screen.getByRole('combobox', { name: t('settings.agents.model.of', { agent }) })).toBeInTheDocument();
    expect(screen.getByLabelText(t('settings.agentArgs', { agent }))).toHaveAttribute('placeholder', t('settings.agents.args.none'));
  }
  fireEvent.change(screen.getByLabelText(t('settings.agentArgs', { agent: 'claude' })), { target: { value: '--verbose' } });
  expect(onChange).toHaveBeenCalledWith({ agentArgs: { claude: '--verbose', codex: '', copilot: '' } });
});

test('Settings › execution › agents lists copilot with its mark and its switch, in English and Portuguese (#873)', () => {
  for (const language of ['en', 'pt'] as const) {
    setLanguage(language);
    const { unmount } = renderCard();
    const copilot = section('copilot');
    expect(copilot.querySelector('svg[data-icon="copilot"]')).not.toBeNull();
    expect(within(copilot).getByRole('switch', { name: t('settings.agents.enabled.of', { agent: 'copilot' }) })).toBeInTheDocument();
    unmount();
  }
});

test('with Copilot installed and enabled, each folder it does not trust yet gets a line under Copilot only, its path in mono with the step; both languages name no other agent (#880)', async () => {
  trustAnswer([HERE]);
  for (const language of ['en', 'pt'] as const) {
    setLanguage(language);
    const { unmount } = renderCard(COPILOT_ON);
    const copilot = section('copilot');
    const path = await within(copilot).findByText(FOLDER);
    expect(path).toHaveClass('font-mono');
    const hint = within(copilot).getByText(t('settings.agents.trust.hint', { agent: 'copilot' }));
    const line = path.closest('li')?.textContent ?? '';
    expect(line).toBe(`${FOLDER} · ${t('settings.agents.trust.step', { agent: 'copilot' })}`); // a local folder's line names no machine
    expect(`${hint.textContent} ${line}`).not.toMatch(/claude|codex/i);
    for (const other of ['claude', 'codex']) expect(within(section(other)).queryByText(FOLDER)).not.toBeInTheDocument();
    unmount();
  }
});

test('no trust hint when every folder is trusted, when Copilot is off in the draft or when the answer is not machine and path pairs (#880, #1332)', async () => {
  const noHint = () => expect(screen.queryByText(t('settings.agents.trust.hint', { agent: 'copilot' }))).not.toBeInTheDocument();
  trustAnswer([]);
  const covered = renderCard(COPILOT_ON);
  await settled();
  noHint();
  covered.unmount();
  trustAnswer([HERE]);
  const off = renderCard({ agentEnabled: { claude: true, codex: true, copilot: false } });
  await settled();
  noHint();
  off.unmount();
  trustAnswer([FOLDER, null, { path: FOLDER }, { machine: 'local', path: 1 }]);
  renderCard(COPILOT_ON);
  await settled();
  noHint();
});

test('with Copilot in distros only, the hint still shows, each line naming its distro: one path in two distros is two lines (#1332)', async () => {
  trustAnswer([{ machine: 'wsl:Debian', path: FOLDER }, { machine: 'wsl:Ubuntu', path: FOLDER }]);
  renderCard(COPILOT_ON, NO_COPILOT);
  const paths = await within(section('copilot')).findAllByText(FOLDER);
  const step = t('settings.agents.trust.step', { agent: 'copilot' });
  expect(paths.map((path) => path.closest('li')?.textContent)).toEqual([`${FOLDER} · Debian · ${step}`, `${FOLDER} · Ubuntu · ${step}`]);
});

test('each installed agent has a cheap and a strong menu, empty as the session\'s model; picking a model patches agentTiers (#1129)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  renderCard({}, ALL_AGENTS, onChange);
  for (const agent of ['claude', 'codex']) {
    for (const tier of ['cheap', 'strong']) {
      expect(screen.getByRole('combobox', { name: t('settings.agents.tier.of', { agent, tier }) })).toHaveTextContent(t('settings.agents.tier.session'));
      expect(within(section(agent)).getByText(t('settings.agents.tier.label', { tier }))).toBeInTheDocument();
    }
  }
  await user.click(screen.getByRole('combobox', { name: t('settings.agents.tier.of', { agent: 'claude', tier: 'cheap' }) }));
  expect(screen.getByText(t('settings.agents.tier.session.hint'))).toBeInTheDocument(); // the empty row's hint, not newSession.model.defaultHint
  expect(screen.queryByText(t('newSession.model.defaultHint', { agent: 'claude' }))).not.toBeInTheDocument();
  await user.type(screen.getByRole('combobox', { name: t('newSession.model.search') }), 'claude-sonnet-9-9-20990101');
  await user.click(await screen.findByRole('option', { name: new RegExp(t('newSession.model.typed', { model: 'claude-sonnet-9-9-20990101' })) }));
  expect(onChange).toHaveBeenCalledWith({ agentTiers: { ...draftFrom(undefined).agentTiers, claude: { cheap: 'claude-sonnet-9-9-20990101', strong: '' } } });
});

test('a disabled agent keeps its cheap and strong menus, inert; an agent off PATH shows none (#1129)', () => {
  const off = renderCard({ agentEnabled: { claude: true, codex: false, copilot: false } });
  for (const tier of ['cheap', 'strong']) {
    const menu = within(section('codex')).getByRole('combobox', { name: t('settings.agents.tier.of', { agent: 'codex', tier }), hidden: true });
    expect(menu.closest('[inert]')).not.toBeNull();
  }
  off.unmount();
  renderCard({}, [{ agent: 'claude', available: true }, { agent: 'codex', available: false }]);
  expect(within(section('codex')).queryByRole('combobox', { name: t('settings.agents.tier.of', { agent: 'codex', tier: 'cheap' }), hidden: true })).not.toBeInTheDocument();
});

const sidebarSwitch = (): HTMLElement => screen.getByLabelText(t('settings.agents.planSidebar'));

test('claude alone has the advanced section, closed at first, its switch described by its hint; turning it on patches the draft (#1261)', () => {
  const onChange = vi.fn();
  renderCard({}, ALL_AGENTS, onChange);
  expect(screen.getAllByText(t('settings.agents.advanced'))).toHaveLength(1);
  const advanced = within(section('claude')).getByText(t('settings.agents.advanced')).closest('details');
  expect(advanced).not.toBeNull();
  expect(advanced?.open).toBe(false);
  expect(advanced?.contains(sidebarSwitch())).toBe(true);
  expect(sidebarSwitch()).not.toBeChecked();
  const hint = document.getElementById(sidebarSwitch().getAttribute('aria-describedby') ?? '');
  expect(hint).toHaveTextContent(t('settings.agents.planSidebar.hint', { agent: 'claude' }));
  fireEvent.click(sidebarSwitch());
  expect(onChange).toHaveBeenCalledWith({ claudePlanSidebar: true });
});

test('with the sidebar allowed the closed section says so in its summary, and the words go once it is open; off, it says nothing (#1261)', () => {
  const off = renderCard();
  expect(screen.queryByText(t('settings.agents.planSidebar.changed'))).not.toBeInTheDocument();
  off.unmount();
  renderCard({ claudePlanSidebar: true });
  const changed = screen.getByText(t('settings.agents.planSidebar.changed'));
  expect(changed.closest('summary')).not.toBeNull();
  expect(changed).toHaveClass('group-open/advanced:hidden');
  expect(sidebarSwitch()).toBeChecked();
});

test('a disabled claude keeps its advanced section inert with its value; a claude off PATH has none (#1261)', () => {
  const off = renderCard({ claudePlanSidebar: true, defaultAgent: 'codex', agentEnabled: { claude: false, codex: true, copilot: false } });
  expect(sidebarSwitch().closest('[inert]')).not.toBeNull();
  expect(sidebarSwitch()).toBeChecked();
  off.unmount();
  renderCard({}, [{ agent: 'claude', available: false }, { agent: 'codex', available: true }]);
  expect(screen.queryByText(t('settings.agents.advanced'))).not.toBeInTheDocument();
});

// #1341: where each agent is, on a Windows with WSL. LOCAL has codex alone, UBUNTU claude alone
const WSL = { wsl: true, defaultDistro: 'Ubuntu-24.04', winget: true };
const NO_WSL = { wsl: false, winget: true };
const STOPPED: MachineStatus = { id: 'wsl:Ubuntu-24.04', status: 'stopped', used: true, lacks: [] };
const argsOf = (agent: string): HTMLElement | null => within(section(agent)).queryByLabelText(t('settings.agentArgs', { agent }));
const buttonOf = (agent: string, name: string): HTMLElement | null => within(section(agent)).queryByRole('button', { name });

test('with WSL each agent keeps its fields and says where it is and where it is missing, in both languages (#1341)', () => {
  const copy = { en: ['in Ubuntu-24.04 · missing on Windows', 'on Windows · missing in Ubuntu-24.04'], pt: ['em Ubuntu-24.04 · falta no Windows', 'no Windows · falta em Ubuntu-24.04'] } as const;
  for (const language of ['en', 'pt'] as const) {
    setLanguage(language);
    const { unmount } = renderCard({}, [], vi.fn(), readOf([LOCAL, UBUNTU], WSL));
    expect(within(section('claude')).getByText(copy[language][0])).toBeInTheDocument();
    expect(within(section('codex')).getByText(copy[language][1])).toBeInTheDocument();
    for (const agent of ['claude', 'codex']) expect(argsOf(agent)).toBeInTheDocument();
    unmount();
  }
});

test('an agent on both machines names Windows first, and the distros as one list; disabled, it says that instead (#1341)', () => {
  setLanguage('en');
  const debian = { ...UBUNTU, id: 'wsl:Debian' };
  const both = { ...LOCAL, agents: ALL_AGENTS.map((a) => ({ ...a })) };
  const { unmount } = renderCard({}, [], vi.fn(), readOf([both, UBUNTU, debian], WSL));
  expect(within(section('claude')).getByText('on Windows and in Ubuntu-24.04 and Debian')).toBeInTheDocument();
  unmount();
  renderCard({ agentEnabled: { claude: true, codex: false, copilot: false } }, [], vi.fn(), readOf([both, UBUNTU], WSL));
  expect(within(section('codex')).getByText('disabled: stages and sessions do not offer codex')).toBeInTheDocument();
});

test('an agent on no used machine reads not installed, though an unused Windows has it; with WSL nothing installs here (#1341)', () => {
  setLanguage('en');
  renderCard({}, ALL_AGENTS, vi.fn(), readOf([{ ...LOCAL, used: false }, UBUNTU], WSL));
  expect(section('codex')).toHaveTextContent('not installed · the Hive looks for codex on PATH when it opens');
  expect(argsOf('codex')).toBeNull();
  expect(buttonOf('codex', 'install')).toBeNull();
  expect(within(section('codex')).queryByRole('link')).toBeNull();
});

test('a stopped distro is named as not checked and never as missing, so the agent keeps its fields (#1341)', () => {
  setLanguage('en');
  renderCard({}, [], vi.fn(), readOf([LOCAL, STOPPED], WSL));
  expect(within(section('claude')).getByText('missing on Windows · Ubuntu-24.04 stopped, not checked')).toBeInTheDocument();
  expect(argsOf('claude')).toBeInTheDocument();
});

test('a distro that could not be read is not checked, and is not said to be stopped (#1341)', () => {
  setLanguage('en');
  renderCard({}, [], vi.fn(), readOf([LOCAL, { ...STOPPED, status: 'helper_failed' }], WSL));
  expect(within(section('codex')).getByText('on Windows · Ubuntu-24.04 not checked')).toBeInTheDocument();
});

test('before the answer an agent of a workspace\'s distro is being checked, after a failed one it is not checked; both keep its fields (#1341)', () => {
  setLanguage('en');
  const codexHere: AgentAvailability[] = [{ agent: 'codex', available: true }];
  const workspaces = [{ name: 'core-api', machine: 'wsl:Ubuntu-24.04' }];
  const { unmount } = renderCard({}, codexHere, vi.fn(), readOf(undefined), workspaces);
  expect(within(section('claude')).getByText(t('tour.tools.checking'))).toBeInTheDocument();
  expect(within(section('codex')).getByText('installed')).toBeInTheDocument();
  expect(argsOf('claude')).toBeInTheDocument();
  unmount();
  renderCard({}, codexHere, vi.fn(), readOf([{ id: 'local', status: 'ready', used: false, lacks: [] }]), workspaces);
  expect(within(section('claude')).getByText('not checked')).toBeInTheDocument();
  expect(argsOf('claude')).toBeInTheDocument();
  expect(screen.queryByText(/Windows|Ubuntu/)).toBeNull();
});

test('without WSL a missing agent is installed in its row, and a job that ends well turns it into an installed one (#1341)', async () => {
  setLanguage('en');
  const facts = { wsl: false, defaultDistro: undefined };
  const answers: Answers = { 'GET /machines': { body: answerOf([LOCAL], facts) } };
  const { asked } = serve(answers);
  function Live() {
    return <AgentsCard draft={{ ...draftFrom(undefined), ...COPILOT_ON }} agents={[]} read={useMachines()} onChange={vi.fn()} onOpenFlow={vi.fn()} />;
  }
  render(<Live />);
  await userEvent.setup().click(await within(section('copilot')).findByRole('button', { name: 'install' }));
  expect(asked).toContain('POST /machines/local/installs/copilot');
  expect(within(section('copilot')).getByRole('status')).toHaveTextContent('installing through winget…');
  expect(section('copilot')).not.toHaveTextContent('not installed');
  expect(buttonOf('copilot', 'cancel')).toHaveFocus();
  expect(buttonOf('claude', 'install')).toBeDisabled(); // the server runs one job at a time
  answers['GET /machines'] = { body: answerOf([{ ...LOCAL, agents: ALL_AGENTS.map((a) => ({ ...a })), lacks: [] }], facts) };
  act(() => emitMachineInstall({ machine: 'local', tool: 'copilot', state: { state: 'done', found: true } }));
  expect(await within(section('copilot')).findByText('installed')).toBeInTheDocument();
  expect(argsOf('copilot')).toBeInTheDocument();
});

test('cancel takes one press, and can be pressed again when its request failed (#1341)', async () => {
  setLanguage('en');
  const user = userEvent.setup();
  let settle: (isCancelled: boolean) => void = () => undefined;
  const cancel = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
  renderCard({}, [], vi.fn(), readOf([LOCAL], NO_WSL, { jobs: { copilot: { state: 'running' } }, cancel }));
  await user.click(buttonOf('copilot', 'cancel')!);
  expect(cancel).toHaveBeenCalledWith('copilot');
  expect(buttonOf('copilot', 'cancel')).toBeDisabled();
  await act(async () => settle(false));
  expect(buttonOf('copilot', 'cancel')).toBeEnabled();
});

test.each<[string, WingetJobs, string]>([
  ['failed', { claude: { state: 'failed', exitCode: 5, lines: ['secret detail'] } }, 'winget stopped before it finished: try again, or use the install page'],
  ['done and not found', { claude: { state: 'done', found: false } }, 'winget finished, but the Hive does not find claude: try again, or use the install page'],
])('an install that %s says so in place of the hint, with the agent\'s page and install beside it (#1341)', async (_name, jobs, text) => {
  setLanguage('en');
  const install = vi.fn();
  renderCard({}, [], vi.fn(), readOf([LOCAL], NO_WSL, { jobs, install }));
  const alert = within(section('claude')).getByRole('alert');
  expect(alert).toHaveTextContent(`${text} · it is the default agent: make another one the default`);
  expect(alert).not.toHaveTextContent('secret detail');
  expect(within(alert).getByRole('link', { name: 'install page' })).toHaveAttribute('href', 'https://example.com/claude');
  expect(section('claude')).not.toHaveTextContent('not installed');
  await userEvent.setup().click(buttonOf('claude', 'install')!);
  expect(install).toHaveBeenCalledWith('claude');
});

test('with no winget only the agent\'s page is left, whatever the last job said; with no Git for Windows the hint says so (#1341)', () => {
  setLanguage('en');
  const jobs: WingetJobs = { copilot: { state: 'failed', exitCode: 1, lines: [] } };
  const { unmount } = renderCard({}, [], vi.fn(), readOf([LOCAL], { wsl: false, winget: false }, { jobs }));
  expect(within(section('copilot')).getByRole('link', { name: 'install page' })).toHaveAttribute('href', 'https://example.com/copilot');
  expect(buttonOf('copilot', 'install')).toBeNull();
  expect(within(section('copilot')).queryByRole('alert')).toBeNull();
  expect(section('copilot')).not.toHaveTextContent('Git for Windows');
  unmount();
  renderCard({}, [], vi.fn(), readOf([{ ...LOCAL, lacks: [lack('git', 'blocking'), ...LOCAL.lacks] }], NO_WSL));
  expect(section('copilot')).toHaveTextContent('not installed · the Hive looks for copilot on PATH when it opens · it also needs Git for Windows');
  expect(section('claude')).toHaveTextContent('it also needs Git for Windows · it is the default agent: make another one the default');
  expect(within(section('copilot')).queryByRole('link')).toBeNull();
  expect(within(section('copilot')).getByRole('switch')).toBeDisabled();
});

test('off Windows a missing agent has no install and no page, and no machine is named (#1341)', () => {
  setLanguage('en');
  renderCard({}, [], vi.fn(), readOf([LOCAL]));
  expect(within(section('codex')).getByText('installed')).toBeInTheDocument();
  expect(section('copilot')).toHaveTextContent('not installed · the Hive looks for copilot on PATH when it opens');
  expect(screen.queryByRole('button', { name: 'install' })).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText(/Windows/)).toBeNull();
});
