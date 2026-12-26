import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MachineGuidance } from '@/components/tour/MachineGuidance';
import { setLanguage, t } from '@/i18n';
import { toast } from '@/lib/toast';
import type { MachineLack, MachineStatus } from '../../src/types';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const GIT_PAGE = 'https://gitforwindows.org';
const PAGE = 'https://example.com/tool';
const lack = (what: MachineLack['what'], url = PAGE): MachineLack => ({ what, kind: 'install', level: 'optional', url });
const machine = (id: string, extra: Partial<MachineStatus> = {}): MachineStatus => ({ id, status: 'ready', used: false, lacks: [], agents: [], tools: [], ...extra });
const WINDOWS = machine('local', { lacks: [lack('git', GIT_PAGE), lack('glab')] });
const UBUNTU = machine('wsl:Ubuntu', { lacks: [lack('node')] });

let answers: Record<string, () => Promise<Response>> = {};
const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => answers[String(input)]?.() ?? jsonResponse({ error: 'the server\'s words' }, 500));
const installs = (...rows: object[]) => async () => jsonResponse({ installs: rows });

beforeEach(() => {
  setLanguage('pt');
  answers = {
    '/machines/local/installs': installs({ tool: 'git', command: 'winget the route says' }, { tool: 'glab', command: 'another' }),
    '/machines/wsl%3AUbuntu/installs': installs({ tool: 'node', url: PAGE, command: 'node the route says' }),
  };
  fetchMock.mockClear();
  vi.mocked(toast.error).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('Windows shows the route\'s command for its first lack, and Git for Windows by its site (#1343)', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<MachineGuidance machine={WINDOWS} hasWinget />);
  expect(screen.getByText('para workspaces no Windows, instale o Git for Windows:')).toBeInTheDocument();
  expect(await screen.findByText('winget the route says')).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'gitforwindows.org' }));
  expect(open).toHaveBeenCalledWith(GIT_PAGE, '_blank', 'noreferrer');
});

test('a distro shows its own command and no link; with no command, the link alone (#1343)', async () => {
  const { unmount } = render(<MachineGuidance machine={UBUNTU} hasWinget />);
  expect(await screen.findByText('node the route says')).toBeInTheDocument();
  expect(screen.getByText('para language servers do npm em Ubuntu, instale o Node 24:')).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
  unmount();
  answers = { '/machines/wsl%3AUbuntu/installs': installs({ tool: 'node', url: PAGE }) };
  const { container } = render(<MachineGuidance machine={UBUNTU} hasWinget />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(screen.getByText('para language servers do npm em Ubuntu, instale o Node 24:')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('tour.tools.page') })).toBeInTheDocument();
  expect(container.querySelector('code')).toBeNull();
});

test('with no winget, Windows has the link and asks for no command (#1343)', () => {
  const { container } = render(<MachineGuidance machine={WINDOWS} hasWinget={false} />);
  expect(screen.getByRole('button', { name: 'gitforwindows.org' })).toBeInTheDocument();
  expect([container.querySelector('code'), fetchMock.mock.calls.length]).toEqual([null, 0]);
});

test('on the one list the copy names no machine (#1343)', async () => {
  const { rerender } = render(<MachineGuidance machine={WINDOWS} hasWinget isOnly />);
  expect(screen.getByText('para instalar o git, o Git for Windows:')).toBeInTheDocument();
  rerender(<MachineGuidance machine={machine('local', { lacks: [lack('glab')] })} hasWinget isOnly />);
  expect(screen.getByText(t('tour.tools.install', { name: 'glab' }))).toBeInTheDocument();
  expect(await screen.findByText('another')).toBeInTheDocument();
});

test('a command that cannot be read leaves the link and a toast in the page\'s words (#1343)', async () => {
  for (const answer of [async () => jsonResponse({ error: 'the server\'s words' }, 500), async () => jsonResponse({})]) {
    vi.mocked(toast.error).mockClear();
    answers = { '/machines/local/installs': answer };
    const { unmount } = render(<MachineGuidance machine={WINDOWS} hasWinget />);
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([[t('settings.workspaces.machineCheckFailed')]]));
    expect(screen.getByRole('button', { name: 'gitforwindows.org' })).toBeInTheDocument();
    unmount();
  }
});

test('a command that fails to be read again gives way to the link (#1343)', async () => {
  const { container, rerender } = render(<MachineGuidance machine={UBUNTU} hasWinget />);
  await screen.findByText('node the route says');
  answers = {};
  rerender(<MachineGuidance machine={{ ...UBUNTU }} hasWinget />);
  expect(await screen.findByRole('button', { name: t('tour.tools.page') })).toBeInTheDocument();
  expect(container.querySelector('code')).toBeNull();
});

test('an answer that comes after the step closed says nothing (#1343)', async () => {
  let refuse = (_err: Error): void => undefined;
  answers = { '/machines/local/installs': () => new Promise((_resolve, reject) => { refuse = reject; }) };
  const { unmount } = render(<MachineGuidance machine={WINDOWS} hasWinget />);
  unmount();
  refuse(new Error('late'));
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(toast.error).not.toHaveBeenCalled();
});

test('a machine read again asks for its command again (#1343)', async () => {
  const { rerender } = render(<MachineGuidance machine={WINDOWS} hasWinget />);
  await screen.findByText('winget the route says');
  rerender(<MachineGuidance machine={WINDOWS} hasWinget />);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  rerender(<MachineGuidance machine={{ ...WINDOWS }} hasWinget />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
});

test('a distro that was not read says why; one with nothing missing says nothing (#1343)', () => {
  const unread = { agents: undefined, tools: undefined };
  const { container, rerender } = render(<MachineGuidance machine={machine('wsl:Ubuntu', { status: 'stopped', ...unread })} hasWinget />);
  expect(container).toHaveTextContent(t('machine.status.stopped', { distro: 'Ubuntu' }));
  rerender(<MachineGuidance machine={machine('wsl:Ubuntu', { status: 'helper_failed', ...unread })} hasWinget />);
  expect(container).toHaveTextContent(t('machine.status.unreachable', { distro: 'Ubuntu', reason: 'helper_failed' }));
  rerender(<MachineGuidance machine={machine('wsl:Ubuntu', { logins: { gh: { loggedIn: false } } })} hasWinget />);
  expect(container).toBeEmptyDOMElement();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a distro says where its Node is, above what it lacks; only the failure has the alert (#1314)', async () => {
  const cases: [string, string, boolean][] = [
    ['node_downloading', 'o Hive está baixando o Node para Ubuntu: as tarefas iniciam quando terminar', false],
    ['node_needed', 'o Hive leva o próprio Node para Ubuntu quando um workspace a usar', false],
    ['node_failed', 'não foi possível baixar o Node para Ubuntu: verifique de novo ou instale o Node 24 nela', true],
  ];
  for (const [status, text, hasAlert] of cases) {
    const { unmount } = render(<MachineGuidance machine={{ ...UBUNTU, status }} hasWinget />);
    expect(screen.getByText(text).closest('p')?.querySelector('svg') !== null).toBe(hasAlert);
    expect(await screen.findByText('node the route says')).toBeInTheDocument();
    unmount();
    const bare = render(<MachineGuidance machine={machine('wsl:Ubuntu', { status })} hasWinget />);
    expect(bare.container).toHaveTextContent(text);
    bare.unmount();
  }
});

test('where the helper needs the distro\'s own Node, the text is for its workspaces, not for language servers (#1314)', async () => {
  render(<MachineGuidance machine={{ ...UBUNTU, status: 'node_missing' }} hasWinget />);
  expect(await screen.findByText('para workspaces em Ubuntu, instale o Node 24, executando dentro dela:')).toBeInTheDocument();
});
