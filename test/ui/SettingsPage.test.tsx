import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import type { SettingsSection } from '@/lib/settings-sections';
import { SETTINGS_CHROME } from '@/lib/window-chrome';
import type { SettingsInfo, Stage } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, AGENT_TIERS_DEFAULT, EDITOR_DEFAULTS, REVIEWER_DEFAULTS, MCP_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';


const info: SettingsInfo = {
  configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }],
  config: {
    auth: { github: 'cli' },
    comb: { prefix: 'HIVE', hiveSource: true, createIn: 'hive', workspaces: [{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }], sources: [{ name: 'board', qualifyId: false, type: 'github', owner: 'acme', number: 1, filter: [], taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] }, epics: 'show', epicFollows: 'aheadThenBehind', epicDeleteActivity: false, switchAt: 'fila' }], flows: [{ name: 'main', stages: [{ name: 'fila', from: { board: ['Ready'] } }], transitions: [] }], commands: [] },
    logLevel: 'info', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, budget: {}, usageRules: [], commandSemaphores: [], accounts: {}, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], variables: {}, shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: EDITOR_DEFAULTS, reviewer: REVIEWER_DEFAULTS, mcp: MCP_DEFAULTS,
  },
};

const jsonResponse = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('/settings/projects')) return jsonResponse([{ number: 1, title: 'One', url: '' }, { number: 2, title: 'Two', url: '' }]);
  if (url.startsWith('/settings/source-columns')) return jsonResponse(['Ready', 'In progress']);
  if (url === '/worktrees') return jsonResponse([]);
  return jsonResponse({});
});

beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const settled = () => waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/settings/source-columns?type=github&owner=acme&number=1&auth=cli'));
const open = (user: UserEvent, s: SettingsSection) => user.click(screen.getByRole('button', { name: t(`settings.section.${s}`) }));
const h1 = () => screen.getByRole('heading', { level: 1 });

test('the nav\'s order, the current item and the pinned maintenance item (#510)', async () => {
  const { unmount } = render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  const nav = screen.getByRole('navigation', { name: t('settings.nav') });
  const buttons = within(nav).getAllByRole('button');
  expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['workspaces', 'fluxo', 'execução', 'regras', 'app', 'editor', 'atalhos', 'manutenção']);
  expect(within(nav).getByRole('button', { name: 'fluxo' })).toHaveAccessibleDescription(t('settings.section.flow.hint'));
  expect(within(nav).getByRole('button', { name: 'execução' })).toHaveAccessibleDescription('agentes, contas, branches'); // #516, #964
  expect(within(nav).getByRole('button', { name: 'workspaces' })).toHaveAttribute('aria-current', 'page');
  expect(h1()).toHaveTextContent('workspaces');
  expect(screen.getByText(t('settings.section.workspaces.description'))).toBeInTheDocument();
  expect(buttons.at(-1)).toBe(within(nav).getByRole('button', { name: 'manutenção' }));
  unmount();

  render(<Settings info={{ ...info, configured: false }} onSaved={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'manutenção' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: t('settings.back') })).not.toBeInTheDocument();
});

test('every setting reachable before is in its section, and only there (#510)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();

  await open(user, 'workspaces');
  expect(screen.getByLabelText(`${t('settings.workspaces.name')} 1`)).toBeInTheDocument();
  expect(screen.getByLabelText(`${t('settings.workspaces.setup')} 1`)).toBeInTheDocument();
  expect(screen.getByLabelText(`${t('settings.workspaces.setup')}: ${t('settings.workspaces.stepTimeout')} 1`)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.commands.add') })).toBeInTheDocument();
  expect(screen.getByRole('group', { name: t('settings.workspaceEnv', { workspace: 'hive' }) })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'hive' })).toBeInTheDocument();

  await open(user, 'flow');
  expect(screen.getByLabelText(t('settings.prefix'))).toBeInTheDocument();
  expect(screen.queryByLabelText(t('settings.epics'))).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.connections.signIn') })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.sources.add') })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: t('settings.sources') })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: t('settings.connections') })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 2, name: 'Comb' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: t('settings.stages') })).toBeInTheDocument();

  await open(user, 'execution');
  expect(screen.getByLabelText(t('settings.branch'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.baseBranch'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.approvalMinutes'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.shutdownIdle'))).toBeInTheDocument();
  for (const key of ['session', 'transcripts', 'nonAutoTasks'] as const) {
    expect(within(screen.getByRole('region', { name: t('settings.deleteActivity') })).getByRole('switch', { name: t(`settings.deleteActivity.${key}`) })).toBeInTheDocument();
  }

  await open(user, 'rules');
  expect(screen.getByLabelText(t('settings.budgetHour'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.budgetDay'))).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: t('settings.showGithubQuota') })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '+ regra' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: t('settings.group.budget') })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: t('settings.group.github') })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: t('settings.group.rules') })).toHaveTextContent('regras de uso'); // #526
  expect(screen.getByText(t('settings.group.rules.hint'))).toBeInTheDocument();
  expect(screen.getByText(t('settings.section.rules.description'))).toBeInTheDocument();
  expect(screen.queryByLabelText(t('settings.consoleLines'))).not.toBeInTheDocument();

  await open(user, 'app');
  expect(screen.getByLabelText(t('settings.language'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.theme'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.terminalFont'))).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: t('settings.trustedDomains.add') })).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.consoleLines'))).toBeInTheDocument();
  expect(screen.getByLabelText(t('settings.onClose'))).toBeInTheDocument();
  expect(screen.queryByLabelText(t('settings.branch'))).not.toBeInTheDocument();

  await open(user, 'shortcuts');
  expect(screen.getByText(t('shortcuts.toggleRight'))).toBeInTheDocument();

  fetchMock.mockClear();
  await open(user, 'maintenance');
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/worktrees'));
  expect(screen.queryByRole('button', { name: t('settings.save') })).not.toBeInTheDocument();
});

test('the footer counts the unsaved changes by section, and an edit survives a section switch (#510)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();

  expect(screen.getByRole('button', { name: t('settings.save') })).toBeDisabled();
  expect(screen.getByRole('button', { name: t('settings.cancel') })).toBeDisabled();
  expect(screen.queryByText(/não salva/)).not.toBeInTheDocument();

  await open(user, 'execution');
  await user.type(screen.getByLabelText(t('settings.branch')), 'x');
  expect(screen.getByText(t('settings.unsaved.one', { sections: 'execução' }))).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.save') })).toBeEnabled();
  expect(screen.getByRole('button', { name: t('settings.cancel') })).toBeEnabled();

  await open(user, 'app');
  await user.click(screen.getByLabelText(t('settings.onClose')));
  await user.click(screen.getByRole('option', { name: t('settings.onClose.quit') }));
  expect(screen.getByText(t('settings.unsaved.other', { n: 2, sections: 'execução, app' }))).toBeInTheDocument();

  await open(user, 'execution');
  expect(screen.getByLabelText(t('settings.branch'))).toHaveValue('x');
});

test('cancelar asks, then reverts every section and stays on the page (#510)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();

  await open(user, 'execution');
  await user.type(screen.getByLabelText(t('settings.branch')), 'x');
  await user.click(screen.getByRole('button', { name: t('settings.cancel') }));
  const confirm = screen.getByRole('alertdialog');
  expect(within(confirm).getByText(t('settings.discard.message'))).toBeInTheDocument();

  await user.click(within(confirm).getByRole('button', { name: t('settings.discard.confirm') }));

  expect(screen.getByLabelText(t('settings.branch'))).toHaveValue('');
  expect(screen.getByRole('button', { name: t('settings.save') })).toBeDisabled();
  expect(screen.getByRole('button', { name: t('settings.cancel') })).toBeDisabled();
  expect(h1()).toHaveTextContent('execução');
});

test('← source and Esc leave at once without changes and ask with them (#294, #510)', async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={onCancel} />);
  await settled();

  await user.keyboard('{Escape}');
  expect(onCancel).toHaveBeenCalledTimes(1);
  onCancel.mockClear();

  await open(user, 'execution');
  await user.type(screen.getByLabelText(t('settings.branch')), 'x');
  await user.keyboard('{Escape}');
  const firstConfirm = screen.getByRole('alertdialog');
  await user.click(within(firstConfirm).getByText(t('settings.cancel')));
  expect(onCancel).not.toHaveBeenCalled();
  expect(screen.getByRole('navigation')).toBeInTheDocument();

  await user.keyboard('{Escape}');
  const secondConfirm = screen.getByRole('alertdialog');
  await user.click(within(secondConfirm).getByRole('button', { name: t('settings.discard.confirm') }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  onCancel.mockClear();

  await user.type(screen.getByLabelText(t('settings.branch')), 'x');
  await user.click(screen.getByRole('button', { name: t('settings.back') }));
  expect(onCancel).not.toHaveBeenCalled();
  const confirm = screen.getByRole('alertdialog');
  await user.click(within(confirm).getByRole('button', { name: t('settings.discard.confirm') }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  onCancel.mockClear();

  await open(user, 'app');
  await user.click(screen.getByLabelText(t('settings.theme')));
  await screen.findByRole('option', { name: t('settings.theme.dark') });
  await user.keyboard('{Escape}');
  expect(onCancel).not.toHaveBeenCalled();
});

test('the nav lists every section while the search holds text; a query with no setting says so (#510, #689)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  const nav = screen.getByRole('navigation', { name: t('settings.nav') });
  const box = () => screen.getByRole('combobox', { name: t('settings.search') });

  await user.type(box(), 'execucao');
  expect(within(nav).getAllByRole('button')).toHaveLength(8);

  await user.clear(box());
  await user.type(box(), 'zzz');
  expect(screen.getByText(t('settings.search.none'))).toBeInTheDocument();
});

test('a problem on save opens its section with the message (#510)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();

  await open(user, 'execution');
  const field = screen.getByLabelText(t('settings.shutdownIdle'));
  await user.clear(field);
  await user.type(field, '0');
  await open(user, 'app');
  fetchMock.mockClear();
  await user.click(screen.getByRole('button', { name: t('settings.save') }));

  expect(h1()).toHaveTextContent('execução');
  expect(await screen.findByRole('alert')).toHaveTextContent(t('settings.error.shutdownIdle'));
  expect(fetchMock).not.toHaveBeenCalledWith('/settings', expect.anything());
});

test('the first run saves an untouched prefilled draft (#294, #510)', async () => {
  const user = userEvent.setup();
  render(<Settings info={{ ...info, configured: false }} onSaved={vi.fn()} />);
  await settled();

  expect(screen.getByRole('button', { name: t('settings.save') })).toBeEnabled();
  expect(screen.queryByRole('button', { name: t('settings.back') })).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('navigation')).toBeInTheDocument();
});

test('the header clears the macOS window buttons, or in full screen the rail, and drags the window, the back button still takes clicks (#583, #295)', async () => {
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  const back = screen.getByRole('button', { name: t('settings.back') });
  expect(back.closest('header')?.className).toContain(SETTINGS_CHROME);
  expect(back.className).toContain('[-webkit-app-region:no-drag]');
});

test('a save the client refuses shows its message in the footer, not under the section heading (#739)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'execution');
  const field = screen.getByLabelText(t('settings.shutdownIdle'));
  await user.clear(field);
  await user.type(field, '0');
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(t('settings.error.shutdownIdle'));
  expect(alert.closest('footer')).not.toBeNull();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

test('a rejected POST /settings shows the server message in the footer, and the next save clears it (#739)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'execution');
  const field = screen.getByLabelText(t('settings.shutdownIdle'));
  await user.clear(field);
  await user.type(field, '45');
  let release = (): void => {};
  fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: 'workspace path is gone' }), { status: 400, headers: { 'content-type': 'application/json' } }));
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('workspace path is gone');
  expect(alert.closest('footer')).not.toBeNull();
  const gate = new Promise<void>((resolve) => { release = resolve; });
  fetchMock.mockImplementationOnce(async () => { await gate; return jsonResponse({}); });
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  release();
});

test('a save error leaves the footer once the draft it was about changes or is reverted (#739)', async () => {
  const user = userEvent.setup();
  render(<Settings info={info} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'execution');
  const field = screen.getByLabelText(t('settings.shutdownIdle'));
  await user.clear(field);
  await user.type(field, '0');
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await screen.findByRole('alert');
  await user.type(field, '5');
  expect(screen.queryByRole('alert')).toBeNull();

  await user.clear(field);
  await user.type(field, '0');
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: t('settings.cancel') }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: t('settings.discard.confirm') }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a save whose stage has approval and a terminou exit is refused on the client: fluxo opens, the footer names the transition and its editor opens, again after a click elsewhere (#918)', async () => {
  const user = userEvent.setup();
  const comb = { ...info.config!.comb, flows: [{ name: 'main', stages: [{ name: 'fila', from: { board: ['Ready'] }, prompt: '/x', approval: true as const }], transitions: [{ from: 'fila', to: 'end', when: 'done' as const }] }] };
  render(<Settings info={{ ...info, config: { ...info.config!, comb } }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'execution');
  const field = screen.getByLabelText(t('settings.shutdownIdle'));
  await user.clear(field);
  await user.type(field, '45'); // a save is disabled with no change (#510)
  fetchMock.mockClear();
  await user.click(screen.getByRole('button', { name: t('settings.save') }));

  const name = 'fila → fim · terminou';
  expect(h1()).toHaveTextContent(t('settings.section.flow'));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(t('settings.transitions.error.useApproved', { name, stage: 'fila' }));
  expect(alert.closest('footer')).not.toBeNull();
  expect(screen.getByRole('region', { name })).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith('/settings', expect.anything());

  await user.click(screen.getByRole('button', { name: /^fila/ })); // the stage's node: a selection, not an edit
  expect(screen.queryByRole('region', { name })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  expect(screen.getByRole('region', { name })).toBeInTheDocument();
});

test('a save refused over a wait opens its stage on its conditions with the footer\'s message; an empty check list says why until the next edit (#1187)', async () => {
  const user = userEvent.setup();
  const stages: Stage[] = [{ name: 'fila', from: { board: ['Ready'] }, prompt: '/x' }, { name: 'PR', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'list', checks: ['build'] }];
  const comb = { ...info.config!.comb, flows: [{ name: 'main', stages, transitions: [] }] };
  render(<Settings info={{ ...info, config: { ...info.config!, comb } }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'flow');
  await user.click(screen.getByRole('button', { name: /^PR/ }));
  const list = () => within(screen.getByRole('group', { name: 'condições' }));
  await user.click(list().getByRole('button', { name: 'remover build' }));
  await user.click(screen.getByRole('button', { name: /^fila/ })); // another stage is open as the save is refused
  await user.click(screen.getByRole('button', { name: t('settings.save') }));

  const footer = within(screen.getByRole('button', { name: t('settings.save') }).closest('footer') as HTMLElement);
  expect(footer.getByRole('alert')).toHaveTextContent('etapa PR: escolha ao menos um check em só estes');
  expect(list().getByRole('alert')).toHaveTextContent('escolha ao menos um check em só estes');
  await waitFor(() => expect(list().getByRole('switch', { name: 'aprovação' })).toHaveFocus()); // the first control of its conditions
  expect(fetchMock).not.toHaveBeenCalledWith('/settings', expect.anything());

  await user.click(list().getByRole('switch', { name: 'executar de novo uma vez' }));
  expect(list().queryByRole('alert')).not.toBeInTheDocument();
  expect(footer.queryByRole('alert')).not.toBeInTheDocument();
});

test('a save refused over a blank prompt with approval lands on that prompt (#1187)', async () => {
  const user = userEvent.setup();
  const comb = { ...info.config!.comb, flows: [{ name: 'main', stages: [{ name: 'fila', from: { board: ['Ready'] }, prompt: '/x', approval: true as const }], transitions: [] }] };
  render(<Settings info={{ ...info, config: { ...info.config!, comb } }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'flow');
  await user.clear(screen.getByLabelText(t('settings.stages.prompt')));
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  expect(await screen.findByRole('alert')).toHaveTextContent('etapa 1: escreva um prompt ou escolha a ação aguardar');
  await waitFor(() => expect(screen.getByLabelText(t('settings.stages.prompt'))).toHaveFocus());
});

test('a config with a gate and a waitForCi stage opens with both as waits and nothing to save (#1187)', async () => {
  const user = userEvent.setup();
  const stages: Stage[] = [{ name: 'fila', from: { board: ['Ready'] }, prompt: '/x' }, { name: 'CI', from: {}, action: 'waitForCi', ciChecks: 'all' }, { name: 'PR', from: {}, approval: true }];
  const comb = { ...info.config!.comb, flows: [{ name: 'main', stages, transitions: [{ from: 'PR', to: 'end', when: 'approved' as const }] }] };
  render(<Settings info={{ ...info, config: { ...info.config!, comb } }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await settled();
  await open(user, 'flow');
  expect(screen.getByRole('button', { name: /^CI/ })).toHaveTextContent('aguarda CI');
  await user.click(screen.getByRole('button', { name: /^PR/ }));
  expect(within(screen.getByRole('group', { name: 'condições' })).getByRole('button', { name: 'passou segue para fim' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.save') })).toBeDisabled();
});
