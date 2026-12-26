import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AgentsCard } from '@/components/settings/AgentsCard';
import { setLanguage, t } from '@/i18n';
import { draftFrom } from '@/lib/settings-form';
import { ALL_AGENTS } from '../../src/agents';
import type { AgentAvailability, UntrustedFolder } from '../../src/types';

beforeEach(() => setLanguage('pt'));
const section = (agent: string): HTMLElement => screen.getByRole('group', { name: agent });
const renderCard = (patch = {}, agents: readonly AgentAvailability[] = ALL_AGENTS, onChange = vi.fn()) =>
  render(<AgentsCard draft={{ ...draftFrom(undefined), ...patch }} agents={agents} onChange={onChange} onOpenFlow={vi.fn()} />);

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
