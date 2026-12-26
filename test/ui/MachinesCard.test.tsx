import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MachinesCard } from '@/components/settings/MachinesCard';
import { setLanguage } from '@/i18n';
import { emitMachineInstall, emitMachines } from '@/lib/machine-events';
import { useMachines } from '@/lib/machines';
import { toast } from '@/lib/toast';
import type { MachinesAnswer, MachineStatus } from '../../src/types';
import { type Answers, answerOf, lack, LOCAL, type Reply, serve, UBUNTU } from './machines-fixtures';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/PtyTab', () => ({ PtyTab: ({ label }: { label: string }) => <div role="log" aria-label={label} /> }));
beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

const WORKSPACES = [{ name: 'core-api', machine: 'local' }, { name: 'agent-hive', machine: 'wsl:Ubuntu-24.04' }];
const INSTALLS = 'GET /machines/wsl%3AUbuntu-24.04/installs';
const COMMANDS: Reply = { body: { installs: ['node', 'codex', 'copilot', 'glab'].map((tool) => ({ tool, url: 'u', command: `install ${tool}` })) } };
const NO_GIT: MachineStatus = { ...LOCAL, tools: LOCAL.tools?.map((tool) => (tool.tool === 'git' ? { tool: 'git', available: false } : tool)), lacks: [lack('git', 'blocking'), ...LOCAL.lacks] };
const OLD_NODE: MachineStatus = {
  ...UBUNTU, status: 'node_old', tools: UBUNTU.tools?.map((tool) => (tool.tool === 'node' ? { ...tool, version: 'v20.19.0' } : tool)), lacks: [lack('node', 'blocking'), ...UBUNTU.lacks],
};
const STOPPED: MachineStatus = { id: UBUNTU.id, status: 'stopped', used: true, lacks: [] };
const DEBIAN: MachineStatus = { id: 'wsl:Debian', status: 'not_checked', used: false, lacks: [] };

function Harness() {
  return <MachinesCard read={useMachines()} workspaces={WORKSPACES} terminalFont="" />;
}
function show(answer: Partial<MachinesAnswer>, more: Answers = {}) {
  const answers: Answers = { 'GET /machines': { body: answer }, [INSTALLS]: COMMANDS, ...more };
  return { answers, ...serve(answers), ...render(<Harness />) };
}
const group = (name: string) => within(screen.getByRole('group', { name }));
const names = (name: string): (string | undefined)[] => group(name).queryAllByRole('listitem').filter((item) => item.dataset.version === undefined).map((item) => item.querySelector('.font-medium')?.textContent ?? undefined);
const versions = (name: string): (string | null)[] => group(name).queryAllByRole('listitem').filter((item) => item.dataset.version !== undefined).map((item) => item.textContent);

test('windows sem git: both machines with their versions, users and rows, and the alert on Git alone', async () => {
  show(answerOf([NO_GIT, UBUNTU, DEBIAN]));
  expect(await screen.findByRole('heading', { name: 'máquinas' })).toBeInTheDocument();
  expect(versions('Windows')).toEqual(['codex 0.98.0']);
  expect(names('Windows')).toEqual(['Git for Windows', 'claude', 'copilot', 'gh', 'glab']);
  expect(group('Windows').getByText('core-api e o terminal local')).toBeInTheDocument();
  expect(versions('Ubuntu-24.04')).toEqual(['node 24.11.0', 'git 2.43.0', 'gh 2.97.0', 'claude 2.1.334']);
  expect(names('Ubuntu-24.04')).toEqual(['codex', 'copilot', 'glab']);
  expect(group('Ubuntu-24.04').getByText('agent-hive · a distro padrão')).toBeInTheDocument();
  expect(group('Ubuntu-24.04').getByText('WSL')).toBeInTheDocument();
  expect(screen.getAllByTestId('machine-alert')).toHaveLength(1);
  expect(group('Windows').getAllByRole('button', { name: 'instalar' })).toHaveLength(5);
  expect(await group('Ubuntu-24.04').findAllByRole('button', { name: 'como instalar' })).toHaveLength(3);
  expect(screen.getByText('Debian também está instalada · nenhum workspace usa, então o Hive não a verifica')).toBeInTheDocument();
});

test('git não instalou: the failure under Git, with try again', async () => {
  const { asked } = show(answerOf([NO_GIT, UBUNTU]), { 'GET /machines/local/installs': { body: { installs: [{ tool: 'git', command: 'x', state: { state: 'failed', exitCode: 1, lines: [] } }] } } });
  expect(await screen.findByRole('alert')).toHaveTextContent('o winget parou antes de terminar · tentar de novo, ou instale pelo site');
  await userEvent.setup().click(screen.getByRole('button', { name: 'tentar de novo' }));
  expect(asked).toContain('POST /machines/local/installs/git');
});

test('windows com git: its version is there and no row has an alert', async () => {
  show(answerOf([LOCAL, UBUNTU]));
  await screen.findByRole('group', { name: 'Windows' });
  expect(versions('Windows')).toEqual(['git 2.52.0', 'codex 0.98.0']);
  expect(screen.queryByTestId('machine-alert')).not.toBeInTheDocument();
});

test('distro sem node 24: Node 24 comes first with the alert and the version found', async () => {
  show(answerOf([LOCAL, OLD_NODE]));
  await screen.findByRole('group', { name: 'Ubuntu-24.04' });
  expect(versions('Ubuntu-24.04')[0]).toBe('node 20.19.0');
  expect(names('Ubuntu-24.04')[0]).toBe('Node 24');
  expect(group('Ubuntu-24.04').getByText('nenhuma tarefa de agent-hive inicia sem ele · a distro tem o 20.19.0')).toBeInTheDocument();
  expect(group('Ubuntu-24.04').getAllByTestId('machine-alert')).toHaveLength(1);
});

test('distro parada: only its line, with no install, and its commands are not asked', async () => {
  const { asked } = show(answerOf([LOCAL, STOPPED]));
  await screen.findByRole('group', { name: 'Ubuntu-24.04' });
  expect(group('Ubuntu-24.04').getByText('está parada, então o Hive não sabe o que ela tem: rode wsl -d Ubuntu-24.04 no Windows e verifique de novo')).toBeInTheDocument();
  expect(group('Ubuntu-24.04').queryByRole('listitem')).not.toBeInTheDocument();
  expect(group('Ubuntu-24.04').queryByRole('button')).not.toBeInTheDocument();
  expect(asked).not.toContain(INSTALLS);
});

test('windows sem git nem winget: each row has its link and no button', async () => {
  show(answerOf([NO_GIT, UBUNTU], { winget: false }));
  await screen.findByRole('group', { name: 'Windows' });
  expect(group('Windows').getAllByRole('link').map((link) => link.textContent)).toEqual(['gitforwindows.org', ...Array.from({ length: 4 }, () => 'página de instalação')]);
  expect(group('Windows').queryByRole('button')).not.toBeInTheDocument();
});

test.each<[string, Reply]>([
  ['wsl false', { body: answerOf([LOCAL], { wsl: false }) }],
  ['no facts, off Windows', { body: { machines: [LOCAL] } }],
  ['a failed read', { status: 500, body: { error: 'x' } }],
])('%s draws nothing', async (_name, reply) => {
  const settled = vi.fn();
  function Watched() {
    const read = useMachines();
    if (read.machines !== undefined) settled();
    return <MachinesCard read={read} workspaces={WORKSPACES} terminalFont="" />;
  }
  serve({ 'GET /machines': reply });
  const { container } = render(<Watched />);
  await waitFor(() => expect(settled).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});

test('an install that ends well takes its row away, with no install button in between', async () => {
  const user = userEvent.setup();
  const { answers } = show(answerOf([LOCAL, UBUNTU]));
  await screen.findByRole('group', { name: 'Windows' });
  const gh = () => group('Windows').getAllByRole('listitem').find((item) => item.textContent?.startsWith('gh'));
  await user.click(within(gh()!).getByRole('button', { name: 'instalar' }));
  expect(within(gh()!).getByRole('status')).toHaveTextContent('instalando pelo winget…');
  let settle: (reply: Reply) => void = () => undefined;
  answers['GET /machines'] = new Promise<Reply>((resolve) => { settle = resolve; });
  act(() => emitMachineInstall({ machine: 'local', tool: 'gh', state: { state: 'done', found: true } }));
  expect(within(gh()!).queryByRole('button', { name: 'instalar' })).not.toBeInTheDocument();
  settle({ body: answerOf([{ ...LOCAL, lacks: LOCAL.lacks.filter((each) => each.what !== 'gh') }, UBUNTU]) });
  await waitFor(() => expect(gh()).toBeUndefined());
});

test('the machines read again after a distro\'s install take its row away', async () => {
  const { answers } = show(answerOf([LOCAL, UBUNTU]));
  await screen.findByRole('group', { name: 'Ubuntu-24.04' });
  const after = answerOf([LOCAL, { ...UBUNTU, lacks: [lack('glab')] }]);
  answers['GET /machines'] = { body: after };
  act(() => emitMachines({ type: 'machines', machine: UBUNTU.id, ...after }));
  expect(names('Ubuntu-24.04')).toEqual(['glab']);
});

test('check again posts with no machine and waits for its answer', async () => {
  let settle: (reply: Reply) => void = () => undefined;
  const pending = new Promise<Reply>((resolve) => { settle = resolve; });
  const { asked, bodies } = show(answerOf([LOCAL, STOPPED]), { 'POST /tools/check': pending });
  const again = await screen.findByRole('button', { name: 'verificar de novo' });
  await userEvent.setup().click(again);
  expect(again).toBeDisabled();
  expect(bodies[asked.indexOf('POST /tools/check')]).toBeUndefined();
  settle({ body: answerOf([LOCAL, UBUNTU]) });
  await waitFor(() => expect(again).toBeEnabled());
  expect(names('Ubuntu-24.04')).toEqual(['codex', 'copilot', 'glab']);
});

test('a check again that fails is a toast, and the button is back (#1340)', async () => {
  show(answerOf([LOCAL, UBUNTU]), { 'POST /tools/check': { status: 500, body: { error: 'x' } } });
  const again = await screen.findByRole('button', { name: 'verificar de novo' });
  await userEvent.setup().click(again);
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Erro inesperado'));
  expect(again).toBeEnabled();
});

test('a distro whose Node is on its way or failed keeps its versions; only the failure has the alert (#1314)', async () => {
  const { unmount } = show(answerOf([LOCAL, { ...UBUNTU, status: 'node_downloading' }]));
  const coming = await screen.findByText('o Hive está baixando o Node para Ubuntu-24.04: as tarefas iniciam quando terminar');
  expect(coming.closest('p')?.querySelector('svg')).toBeNull();
  expect(versions('Ubuntu-24.04')).toHaveLength(4);
  unmount();
  show(answerOf([LOCAL, { ...UBUNTU, status: 'node_failed' }]));
  const failed = await screen.findByText('não foi possível baixar o Node para Ubuntu-24.04: verifique de novo ou instale o Node 24 nela');
  expect(failed.closest('p')?.querySelector('svg')).not.toBeNull();
});

test('a distro on the Hive\'s Node says so under its versions, and one on its own says nothing (#1314)', async () => {
  const { unmount } = show(answerOf([LOCAL, { ...UBUNTU, hiveNode: '24.22.3' }]));
  expect(await screen.findByText('o Hive roda no próprio Node 24.22.3 aqui')).toBeInTheDocument();
  unmount();
  show(answerOf([LOCAL, UBUNTU]));
  await screen.findByRole('group', { name: 'Ubuntu-24.04' });
  expect(screen.queryByText(/o Hive roda no próprio Node/)).not.toBeInTheDocument();
});
