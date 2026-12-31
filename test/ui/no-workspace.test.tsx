import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { toast } from '@/lib/toast';
import { PlusMenu } from '@/components/ActivitiesPanel';
import { CreateTaskDialog } from '@/components/CreateTaskDialog';
import { NewSourceDialog } from '@/components/settings/NewSourceDialog';
import { AskAgentDialog } from '@/components/benchmark/ask/AskAgentDialog';
import { useQuickActions } from '@/components/quick-actions';
import { AgentsContext } from '@/components/NewRunButton';
import { AgentModelChip } from '@/components/plugins/AgentModelChip';
import { TestButton } from '@/components/plugins/PluginsHead';
import { setLanguage, t } from '@/i18n';
import { HIVE_ONLY, CreateTargetsContext } from '@/lib/create-targets';
import { mainFlows } from '../fixtures/main-flow.js';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }) }));

const REASON = (): string => t('workspace.addFirst');
const named = (label: string) => (name: string): boolean => name.startsWith(label);

beforeEach(() => {
  setLanguage('en');
  vi.mocked(toast).mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse([])));
});
afterEach(() => vi.unstubAllGlobals());

test('with no workspace, nova atividade and the new terminal toast add a workspace first and open nothing (#657)', () => {
  const newActivity = vi.fn();
  const openRun = vi.fn();
  const { result } = renderHook(() => useQuickActions({ workspaces: [], openRun, newActivity, hasKeys: false, isMonitor: false }));
  act(() => {
    result.current.newActivity();
    result.current.localTerminal();
  });
  expect([newActivity.mock.calls.length, openRun.mock.calls.length]).toEqual([0, 0]);
  expect(vi.mocked(toast).mock.calls).toEqual([[REASON()], [REASON()]]);
});

test('the + menu disables nova atividade with the reason while there is no workspace, and keeps adicionar pasta (#657)', async () => {
  const user = userEvent.setup();
  render(<PlusMenu nav={{ newActivity: vi.fn(), addWorkspace: vi.fn() }} label="plus" hasWorkspace={false} />);
  await user.click(screen.getByRole('button', { name: 'plus' }));
  const item = await screen.findByRole('menuitem', { name: named(t('activities.new')) });
  expect(item).toHaveAttribute('aria-disabled', 'true');
  expect(item).toHaveTextContent(REASON());
  expect(screen.getByRole('menuitem', { name: t('workspace.addFolder') })).not.toHaveAttribute('aria-disabled');
});

test('the create-task dialog keeps create disabled and says why with no workspace (#657)', () => {
  const state = { workspaces: [], flows: mainFlows([{ name: 'dev', from: {}, prompt: 'x' }]), sourceWorkspaces: {} };
  render(<CreateTargetsContext.Provider value={HIVE_ONLY}><CreateTaskDialog state={state} title="Fix login" onOpenTask={vi.fn()} onClose={vi.fn()} /></CreateTargetsContext.Provider>);
  expect(screen.getByRole('button', { name: named(t('create.submit')) })).toBeDisabled();
  expect(screen.getByText(REASON())).toBeInTheDocument();
});

test('the new-source dialog cannot add a source with no workspace and says why (#657)', () => {
  render(<NewSourceDialog open auth="cli" workspaces={[]} flowId="f1" takenNames={[]} onOpenChange={vi.fn()} onAdd={vi.fn()} onOpenConnections={vi.fn()} />);
  expect(screen.getByRole('button', { name: t('newSource.add') })).toBeDisabled();
  expect(screen.getByText(REASON())).toBeInTheDocument();
});

test('the ask-the-agent dialog says why it cannot submit with no workspace (#657)', () => {
  render(<AskAgentDialog experiments={[]} workspaces={[]} onClose={vi.fn()} />);
  expect(screen.getByRole('button', { name: named(t('benchmark.ask.submit')) })).toBeDisabled();
  expect(screen.getByText(REASON())).toBeInTheDocument();
});

test('the plugins head\'s test button is drawn disabled with the reason when there is no workspace, and names the workspace otherwise (#657)', () => {
  const { unmount } = render(<TestButton />);
  const none = screen.getByRole('button', { name: t('plugins.head.testNone') });
  expect(none).toBeDisabled();
  expect(none.parentElement).toHaveAttribute('title', REASON());
  unmount();
  render(<TestButton target="hive" />);
  expect(screen.getByRole('button', { name: t('plugins.head.test', { workspace: 'hive' }) }).parentElement).toHaveAttribute('title', t('plugins.head.soon'));
});

test('the reviewer\'s and the assist\'s agent chip keeps the agents but disables the model menu with the reason when there is no workspace (#657)', async () => {
  const user = userEvent.setup();
  render(
    <AgentsContext.Provider value={[{ agent: 'claude', available: true }]}>
      <AgentModelChip pick={{ agent: 'claude', model: '' }} onPick={vi.fn()} label="chip" />
    </AgentsContext.Provider>,
  );
  await user.click(screen.getByRole('button', { name: 'chip' }));
  expect(await screen.findByRole('combobox', { name: t('newSession.model') })).toBeDisabled();
  expect(screen.getByText(REASON())).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'claude' })).toBeEnabled();
});
