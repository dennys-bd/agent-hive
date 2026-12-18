import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskMenu } from '@/components/TaskMenu';
import { setLanguage } from '@/i18n';
import type { Flow, Stage, State, Task } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { flatten } from '../../src/flows.js';
import { withPointedWork } from '../fixtures/work';

// Its own file: Radix's ContextMenu opens once per file under jsdom. Two flows, the task in the first: its own stages loose, the other flow's
// inside a submenu named after it, then tirar do fluxo (#1176). fireEvent.click reaches an item nested in a submenu, userEvent.click does not.
const stage = (name: string, prompt?: string): Stage => ({ name, from: { board: [name] }, ...(prompt ? { prompt } : {}) });
const FLOWS: Flow[] = [
  { name: 'main', stages: [stage('dev', '/build {url}'), stage('review'), stage('ship')], transitions: [] },
  { name: 'bug', stages: [stage('triage', '/triage {url}'), stage('fix')], transitions: [] },
];
const TASK: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'dev', auto: true };
const state: State = withPointedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], flows: FLOWS, ...flatten(FLOWS), tasks: [TASK], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [],
  workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
const parts = (menu: HTMLElement): string[] => [...menu.querySelectorAll('[role^="menuitem"], [role="separator"]')].map((el) => (el.getAttribute('role') === 'separator' ? '---' : el.textContent ?? ''));

test('with two flows, mover para › lists its own flow\'s other stages loose, the other flow in a submenu named after it, then tirar do fluxo; a pick posts move-to (#1176)', async () => {
  const user = userEvent.setup();
  render(<TaskMenu task={TASK} state={state}><li>card</li></TaskMenu>);
  fireEvent.contextMenu(screen.getByText('card'));
  await user.click(await screen.findByRole('menuitem', { name: 'mover para' }));
  const sub = (await screen.findByRole('menuitem', { name: 'review' })).closest<HTMLElement>('[role="menu"]')!;
  expect(parts(sub)).toEqual(['review', 'ship', '---', 'bug', '---', 'tirar do fluxo']);
  expect(within(sub).queryByRole('menuitem', { name: 'triage' })).not.toBeInTheDocument(); // the other flow's stages only inside its submenu
  within(sub).getByRole('menuitem', { name: 'bug' }).focus();
  await user.keyboard('{ArrowRight}');
  const bug = (await screen.findByRole('menuitem', { name: 'triage' })).closest<HTMLElement>('[role="menu"]')!;
  expect(parts(bug)).toEqual(['triage', 'fix']); // every stage, the automatic one too
  fireEvent.click(within(bug).getByRole('menuitem', { name: 'fix' }));
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith('/tasks/I1/move-to', expect.objectContaining({ method: 'POST', body: JSON.stringify({ stage: 'fix' }) })));
});
