import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { MainDock } from '@/components/MainDock';
import { readMonitorFocus } from '@/lib/monitor-focus';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { toast } from '@/lib/toast';
import type { Worker } from '../../src/types';
import { activityIdOf, withPointedWork, type WithWork } from '../fixtures/work';
import { answer, measure, pin, posts, setUpPanels, tearDownPanels, typedInto } from './monitor-panel-harness';
import { stateOf } from './search-fixtures';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));
vi.mock('@/hooks/use-task-tree', () => ({ useTaskTree: () => ({ status: 'loading' }) }));

// The run-command key with the monitor shown (#973). Outside it, MainDock.run-command.test.tsx
const taskA: WithWork = { item: { itemId: 'A', id: '1', title: 'Task A', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', worktree: '/w/a', workspace: 'hive', auto: true };
const working: Worker = { id: 's1', activityId: activityIdOf('A'), status: 'working', runId: 'W1' };

beforeEach(() => {
  setUpPanels();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  setShortcuts({});
  tearDownPanels();
});

function showMonitor(commands: string[] = ['seed'], task: WithWork = taskA): void {
  const work = withPointedWork({ tasks: [task], workers: [working], terminals: [], activities: [], activityRecords: [] });
  render(
    <MainDock
      fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[task]} workers={[working]} terminals={[]}
      liveActivities={work.activities} activityRecords={work.activityRecords} search={{ state: stateOf([task], { workers: [working], commands: { hive: commands } }) }}
      onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />}
    >
      <main>fluxo</main>
    </MainDock>,
  );
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  measure();
}
/** false: the page prevented the key, so it reached no pty and reloaded nothing. */
const runKey = (over: KeyboardEventInit = {}): boolean =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true, ...over });
const field = (): HTMLElement | null => screen.queryByRole('combobox', { name: 'comando' });

test.each([['no command', []], ['one', ['seed']], ['several', ['seed', 'build']]])('with %s it opens the focused panel\'s picker, starts nothing and types nothing (#973)', (_name, commands) => {
  pin('A');
  showMonitor(commands);
  answer('W1');
  expect(document.activeElement?.tagName).toBe('TEXTAREA');
  expect(runKey()).toBe(false);
  expect(field()).toHaveFocus();
  expect(screen.queryByRole('dialog', { name: 'busca' })).not.toBeInTheDocument();
  expect([posts(), typedInto('W1')]).toEqual([[], []]);
});

test('pressed again in the picker it leaves the picker and its text as they are (#973)', () => {
  pin('A');
  showMonitor();
  runKey();
  fireEvent.change(field()!, { target: { value: 'pnpm' } });
  expect(runKey()).toBe(false);
  expect(field()).toHaveValue('pnpm');
});

test('in the open ⋯ menu, in a dialog and with Settings open it does nothing, and is prevented all the same (#973)', async () => {
  const user = userEvent.setup();
  pin('A');
  showMonitor();
  act(() => screen.getByRole('button', { name: 'menu do painel de #1 Task A' }).focus());
  await user.keyboard('{Enter}');
  await screen.findAllByRole('menuitem');
  expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  expect(runKey()).toBe(false);
  expect(readMonitorFocus().isPicking).toBe(false);
  await user.keyboard('{Escape}');
  const dialog = document.body.appendChild(document.createElement('div'));
  onTestFinished(() => dialog.remove());
  dialog.setAttribute('role', 'dialog');
  const inside = dialog.appendChild(document.createElement('button'));
  act(() => inside.focus());
  expect(runKey()).toBe(false);
  expect(readMonitorFocus().isPicking).toBe(false);
  act(() => inside.blur());
  dialog.removeAttribute('role');
  dialog.setAttribute('data-settings-page', '');
  expect(runKey()).toBe(false);
  expect(readMonitorFocus().isPicking).toBe(false);
});

test('on a task with no worktree a toast says why, and no picker opens (#973)', () => {
  vi.mocked(toast).mockClear();
  pin('A');
  showMonitor(['seed'], { ...taskA, worktree: undefined });
  expect(runKey()).toBe(false);
  expect(vi.mocked(toast).mock.calls).toEqual([['esta atividade não tem uma worktree pronta para executar']]);
  expect(field()).not.toBeInTheDocument();
});

test('with no panel it does nothing (#973)', () => {
  showMonitor();
  expect(readMonitorFocus().focused).toBeUndefined();
  expect(runKey()).toBe(false);
  expect(field()).not.toBeInTheDocument();
  expect(posts()).toEqual([]);
});

test('rebound, it follows the config (#973)', () => {
  pin('A');
  showMonitor();
  setShortcuts({ runCommand: 'CmdOrCtrl+Alt+Shift+R' });
  runKey();
  expect(field()).not.toBeInTheDocument();
  runKey({ altKey: true });
  expect(field()).toBeInTheDocument();
});
