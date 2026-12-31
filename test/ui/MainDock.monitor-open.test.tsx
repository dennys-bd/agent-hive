import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MainDock } from '@/components/MainDock';
import { updateMonitorView, withShown } from '@/lib/monitor-view';
import type { Terminal, Worker } from '../../src/types';
import { activityIdOf, localPairs, withPointedWork, type WithWork } from '../fixtures/work';
import { answer, KEYS, fakeBridge, measure, pin, posts, settle, setUpPanels, tearDownPanels, typedInto } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/hooks/use-task-tree', () => ({ useTaskTree: () => ({ status: 'loading' }) }));

const taskA: WithWork = { item: { itemId: 'A', id: '1', title: 'Task A', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true, workerId: 's1' };
const worker: Worker = { id: 's1', status: 'working', activityId: activityIdOf('A'), runId: 'W1' };
const shell: Terminal = { terminalId: 'W2', activityId: activityIdOf('A'), startedAt: '2026-09-27T10:00:00.000Z', cwd: '/repo' };

beforeEach(() => {
  setUpPanels();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(tearDownPanels);

test('Ctrl+Shift+Enter in the monitor shows the activities view on the tab of the run the panel shows; held, it types nothing there (#966)', () => {
  const work = withPointedWork({ tasks: [taskA], workers: [worker], terminals: [shell], ...localPairs(['hive']) });
  pin('A');
  act(() => updateMonitorView((view) => withShown(view, 'A', { ptyId: 'W2' })));
  render(
    <MainDock
      fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[taskA]} workers={[worker]} terminals={[shell]}
      liveActivities={work.activities} activityRecords={work.activityRecords} onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />}
    >
      <main>fluxo</main>
    </MainDock>,
  );
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  measure();
  answer('W2');
  fireEvent.keyDown(document.activeElement ?? document.body, KEYS.open);
  const tabs = within(screen.getByRole('tablist', { name: 'abas' }));
  expect(tabs.getByRole('tab', { selected: true })).toHaveTextContent('Terminal');
  answer('W2');
  expect(fireEvent.keyDown(document.activeElement ?? document.body, { ...KEYS.open, repeat: true })).toBe(false);
  expect(typedInto('W2')).toEqual([]);
  expect(posts()).toEqual([]);
});

test('Ctrl+Shift+Enter on a run a detached window holds brings that window forward and keeps the monitor (#966)', async () => {
  const bridge = fakeBridge([{ activity: 'A', ref: { kind: 'run', ptyId: 'W2' } }]);
  vi.stubGlobal('hive', { ...window.hive, onDock: () => undefined }); // MainDock listens for a tab dragged back
  const work = withPointedWork({ tasks: [taskA], workers: [worker], terminals: [shell], ...localPairs(['hive']) });
  pin('A');
  act(() => updateMonitorView((view) => withShown(view, 'A', { ptyId: 'W2' })));
  render(
    <MainDock
      fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[taskA]} workers={[worker]} terminals={[shell]}
      liveActivities={work.activities} activityRecords={work.activityRecords} onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />}
    >
      <main>fluxo</main>
    </MainDock>,
  );
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  measure();
  await settle();
  const panel = screen.getByRole('region', { name: '#1 Task A' });
  act(() => panel.focus());
  fireEvent.keyDown(panel, KEYS.open);
  await settle();
  expect(bridge.focusTab).toHaveBeenCalledExactlyOnceWith('A', 'W2');
  expect(screen.getByRole('region', { name: '#1 Task A' })).toBeVisible();
  expect(screen.queryByRole('tablist', { name: 'abas' })).not.toBeInTheDocument();
});
