import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskMenu } from '@/components/TaskMenu';
import { setLanguage } from '@/i18n';
import type { Stage, State, Task } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { withPointedWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';

// Its own file (Radix's ContextMenu opens once per file under jsdom): one flow, so no flow submenu and no separator for it (#1176).
const stages: Stage[] = [{ name: 'dev', from: { board: ['dev'] }, prompt: '/build {url}' }, { name: 'review', from: { board: ['review'] } }];
const TASK: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'dev', auto: true };
const state: State = withPointedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed(stages, []), tasks: [TASK], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [],
  workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }))); });

test('with one flow, mover para › holds the other stages and tirar do fluxo, with no flow submenu (#1176)', async () => {
  const user = userEvent.setup();
  render(<TaskMenu task={TASK} state={state}><li>card</li></TaskMenu>);
  fireEvent.contextMenu(screen.getByText('card'));
  await user.click(await screen.findByRole('menuitem', { name: 'mover para' }));
  const sub = (await screen.findByRole('menuitem', { name: 'review' })).closest<HTMLElement>('[role="menu"]')!;
  expect([...sub.querySelectorAll('[role^="menuitem"], [role="separator"]')].map((el) => (el.getAttribute('role') === 'separator' ? '---' : el.textContent))).toEqual(['review', '---', 'tirar do fluxo']);
  expect(sub.querySelector('[aria-haspopup="menu"]')).toBeNull();
});
