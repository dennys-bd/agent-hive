import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { INSTALL } from '@/components/tour/install-guide';
import { ToolsStep } from '@/components/tour/ToolsStep';
import { TourFoot } from '@/components/tour/TourCard';
import { setLanguage, t } from '@/i18n';
import { toast } from '@/lib/toast';
import type { AgentAvailability, MachineLack, MachinesAnswer, MachineStatus, ToolAvailability } from '../../src/types';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const AGENTS: AgentAvailability[] = [{ agent: 'claude', available: true, version: '2.1.334 (Claude Code)' }, { agent: 'codex', available: true }, { agent: 'copilot', available: true }];
const NO_AGENT: AgentAvailability[] = AGENTS.map(({ agent }) => ({ agent, available: false }));
const tools = (...missing: string[]): ToolAvailability[] => (['git', 'gh', 'glab'] as const).map((tool) => ({ tool, available: !missing.includes(tool) }));
const lack = (what: MachineLack['what'], url = 'https://example.com'): MachineLack => ({ what, kind: 'install', level: 'optional', url });
const GIT_LACK = lack('git', 'https://gitforwindows.org');
const WINDOWS: MachineStatus = { id: 'local', status: 'ready', used: false, agents: NO_AGENT, tools: tools('git', 'gh', 'glab'), lacks: [GIT_LACK] };
const UNREAD: MachineStatus = { id: 'wsl:Ubuntu', status: 'not_checked', used: false, lacks: [] };
const UBUNTU: MachineStatus = { ...UNREAD, status: 'ready', agents: AGENTS, tools: [...tools('glab'), { tool: 'node', available: true, version: 'v20.19.0' }], lacks: [lack('node')] };
const STOPPED: MachineStatus = { ...UNREAD, status: 'stopped' };
const withWsl = (...machines: MachineStatus[]): MachinesAnswer => ({ machines, wsl: true, defaultDistro: 'Ubuntu', winget: true });

type Answer = { body: unknown; status?: number; held?: Promise<void> }; // held: answered only once it resolves
let listed: () => Promise<Response>;
let checks: Answer[] = [];
const COMMANDS: Record<string, object[]> = {
  '/machines/local/installs': [{ tool: 'git', command: 'windows git' }],
  '/machines/wsl%3AUbuntu/installs': [{ tool: 'node', command: 'ubuntu node' }],
};
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url === '/machines') return listed();
  if (url !== '/tools/check') return jsonResponse({ installs: COMMANDS[url] });
  const next = checks.shift();
  if (next === undefined) throw new Error('an unexpected check');
  await next.held;
  return jsonResponse(next.body, next.status);
});
const onChecked = vi.fn(async () => undefined);
const answers = (body: unknown, status?: number): void => { listed = async () => jsonResponse(body, status); };
const posted = (): unknown[] => fetchMock.mock.calls.filter(([url]) => url === '/tools/check').map(([, init]) => (init?.body === undefined ? undefined : JSON.parse(String(init.body))));
const on = (platform: string): void => { vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform); };

beforeEach(() => {
  setLanguage('en');
  answers({ machines: [{ id: 'local', status: 'ready', used: false, lacks: [] }] });
  checks = [];
  onChecked.mockClear();
  fetchMock.mockClear();
  vi.mocked(toast.error).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const step = (agents: AgentAvailability[] = AGENTS, list: ToolAvailability[] = tools('glab')) => (
  <ToolsStep label="1 of 8" style={{ left: '50%', top: '30%' }} agents={agents} tools={list} onChecked={onChecked} foot={<TourFoot label="1 of 8" next={t('tour.next')} onSkip={vi.fn()} onNext={vi.fn()} />} />
);
const card = (): HTMLElement => screen.getByRole('dialog', { name: '1 of 8' });
const listRows = (): (string | null)[][] => within(screen.getByRole('list', { name: t('tour.tools.title') })).getAllByRole('listitem').map((li) => [...li.children].map((cell) => cell.textContent));
const table = (): Promise<HTMLElement> => screen.findByRole('table', { name: t('tour.tools.machines.title') });
const headers = (): (string | null)[] => screen.getAllByRole('columnheader').map((th) => th.textContent);
const rowOf = (name: string): (string | null)[] => within(screen.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').map((td) => td.textContent);
const checkAgain = () => screen.getByRole('button', { name: t('tour.tools.check') });

test('macOS: the one list at once, the notes, and the static line of the first one missing, agents first (#657, #1343)', () => {
  on('MacIntel');
  render(step([AGENTS[0]!, { agent: 'codex', available: false }], tools('git')));
  expect(card()).toHaveTextContent(t('tour.tools.title'));
  expect(listRows()).toEqual([['claude', t('tour.tools.version', { version: '2.1.334' })], ['codex', t('tour.tools.missing')], ['git', t('tour.tools.missing')], ['gh', t('tour.tools.found')], ['glab', t('tour.tools.found')]]);
  expect(screen.getByText(t('tour.tools.install', { name: 'codex' }))).toBeInTheDocument();
  expect(screen.getByText(INSTALL.codex.commands.mac!)).toBeInTheDocument();
  for (const note of ['tour.tools.agents', 'tour.tools.git', 'tour.tools.prs'] as const) expect(screen.getByText(t(note))).toBeInTheDocument();
});

test('Linux: git, gh and glab have their page and no command; with everything found there is no guidance (#1343)', () => {
  on('Linux x86_64');
  const { container, unmount } = render(step(AGENTS, tools('git')));
  expect(screen.getByText(t('tour.tools.install', { name: 'git' }))).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('tour.tools.page') })).toBeInTheDocument();
  expect(container.querySelector('code')).toBeNull();
  unmount();
  render(step(AGENTS, tools()));
  expect(screen.queryByText(t('tour.tools.page'))).toBeNull();
});

test('a Windows without WSL: checking, then the one list with no machine named and the route\'s command (#1343)', async () => {
  on('Win32');
  answers({ machines: [WINDOWS], wsl: false, winget: true });
  render(step());
  expect(screen.getByRole('status')).toHaveTextContent(t('tour.tools.checking'));
  expect(screen.queryByRole('list')).toBeNull();
  expect(await screen.findByText('windows git')).toBeInTheDocument();
  expect(listRows()[0]).toEqual(['claude', t('tour.tools.missing')]); // the answer's, not the props'
  expect(screen.getByText('to install git, Git for Windows:')).toBeInTheDocument();
  expect(card()).toHaveClass('w-[300px]');
  expect(screen.queryByRole('table')).toBeNull();
});

test('a Windows with WSL: a wide card, a column per machine, each one\'s command, and next stays on (#1343)', async () => {
  on('Win32');
  answers(withWsl({ ...WINDOWS, used: true }, { ...UBUNTU, used: true }));
  render(step());
  await table();
  expect(card()).toHaveClass('w-[420px]');
  expect(card().style.top).toBe('14%');
  expect(card()).toHaveTextContent(t('tour.tools.machines.text'));
  expect(headers()).toEqual(['Windows', 'Ubuntu · WSL']);
  expect(rowOf('git')).toEqual([t('tour.tools.missing'), t('tour.tools.found')]);
  expect(rowOf('node')).toEqual([t('tour.tools.nodeBundled'), '20.19.0']);
  expect(await screen.findByText('windows git')).toBeInTheDocument();
  expect(await screen.findByText('ubuntu node')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('tour.next') })).toBeEnabled();
  expect(posted()).toEqual([]);
});

test('with no workspace yet a running default distro is asked for once, by name, and its column fills (#1343)', async () => {
  on('Win32');
  answers(withWsl(WINDOWS, UNREAD, { ...UNREAD, id: 'wsl:Debian' }));
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  checks = [{ body: withWsl(WINDOWS, UBUNTU, { ...UNREAD, id: 'wsl:Debian' }), held }];
  render(step());
  await table();
  expect(headers()).toEqual(['Windows', 'Ubuntu · WSL']);
  expect(rowOf('claude')).toEqual([t('tour.tools.missing'), t('tour.tools.checking')]);
  expect(screen.getByRole('button', { name: t('tour.next') })).toBeEnabled();
  release();
  await waitFor(() => expect(rowOf('claude')).toEqual([t('tour.tools.missing'), '2.1.334']));
  expect(posted()).toEqual([{ machine: 'wsl:Ubuntu' }]);
});

test('a default distro whose first read fails is not checked, with a toast, and check again is on (#1343)', async () => {
  on('Win32');
  answers(withWsl(WINDOWS, UNREAD));
  checks = [{ body: { error: 'the server\'s words' }, status: 500 }];
  render(step());
  await table();
  await waitFor(() => expect(checkAgain()).toBeEnabled());
  expect(rowOf('git')).toEqual([t('tour.tools.missing'), t('tour.tools.notChecked')]);
  expect(vi.mocked(toast.error).mock.calls).toEqual([[t('settings.workspaces.machineCheckFailed')]]);
  expect(posted()).toEqual([{ machine: 'wsl:Ubuntu' }]);
});

test('a stopped default distro is named as not checked and never asked for on opening; check again still reads Windows (#1343)', async () => {
  on('Win32');
  answers(withWsl(WINDOWS, STOPPED));
  render(step());
  await table();
  expect(rowOf('git')).toEqual([t('tour.tools.missing'), t('tour.tools.notChecked')]);
  expect(card()).toHaveTextContent(t('machine.status.stopped', { distro: 'Ubuntu' }));
  expect(posted()).toEqual([]);
  checks = [{ body: { error: 'stopped', reason: 'stopped' }, status: 409 }, { body: withWsl({ ...WINDOWS, tools: tools(), lacks: [] }, STOPPED) }];
  await userEvent.setup().click(checkAgain());
  await waitFor(() => expect(rowOf('git')).toEqual([t('tour.tools.found'), t('tour.tools.notChecked')]));
  expect(posted()).toEqual([{ machine: 'wsl:Ubuntu' }, undefined]);
  await waitFor(() => expect(onChecked).toHaveBeenCalled());
  expect(toast.error).not.toHaveBeenCalled();
});

test('check again names no machine once workspaces use them, updates the lists and reloads through onChecked (#657, #1343)', async () => {
  on('Win32');
  const used = { ...WINDOWS, used: true };
  answers(withWsl(used, UNREAD));
  render(step());
  await table();
  expect(headers()).toEqual(['Windows']);
  checks = [{ body: withWsl({ ...used, tools: tools('glab') }, UNREAD) }];
  await userEvent.setup().click(checkAgain());
  await waitFor(() => expect(rowOf('git')).toEqual([t('tour.tools.found')]));
  await waitFor(() => expect(onChecked).toHaveBeenCalledTimes(1));
  expect(posted()).toEqual([undefined]);
});

test('a check again that fails says so in the page\'s words and keeps the lists (#1343)', async () => {
  on('MacIntel');
  render(step());
  checks = [{ body: { error: 'the server\'s words' }, status: 500 }];
  await userEvent.setup().click(checkAgain());
  await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([[t('settings.workspaces.machineCheckFailed')]]));
  expect(listRows()).toHaveLength(6);
  expect(onChecked).not.toHaveBeenCalled();
  await waitFor(() => expect(checkAgain()).toBeEnabled());
});

test('when the machines cannot be read on Windows the list is the props\' and there is no guidance (#1343)', async () => {
  on('Win32');
  answers({ error: 'down' }, 500);
  const { container } = render(step(AGENTS, tools('git')));
  await screen.findByRole('list');
  expect(listRows()[3]).toEqual(['git', t('tour.tools.missing')]);
  expect([container.querySelector('code'), screen.queryByText(t('tour.tools.page'))]).toEqual([null, null]);
});
