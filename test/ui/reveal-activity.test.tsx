import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MonitorSidebar } from '@/components/monitor/MonitorSidebar';
import { revealActivity } from '@/components/monitor/reveal-activity';
import { setLanguage } from '@/i18n';
import { readMonitorFocus, resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView, updateMonitorView, withSection, withWorkspaceOpen } from '@/lib/monitor-view';
import { resetViewState } from '@/lib/view-state';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';
import { SLOT } from './monitor-panel-harness';

const scrolled = vi.fn();
beforeEach(() => {
  setLanguage('pt');
  resetViewState();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input) === '/workspaces/branches' ? [] : { ok: true }), { status: 200 })));
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, how) { scrolled(this.getAttribute('data-monitor-row'), how); });
  scrolled.mockClear();
});
afterEach(() => { resetMonitorFocus(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const draw = (): void => { render(<MonitorSidebar {...SLOT} isShown isSidebarOpen sideTab="files" activities={MONITOR_ACTIVITIES} />); };
const closeAll = (): void => act(() => updateMonitorView((view) => withWorkspaceOpen(withSection(view, 'activities', { isOpen: false }), 'hive', false)));

test('an activity in view has its panel focused, and the sidebar stays as it is (#984)', () => {
  draw();
  act(() => setPanelsInView(['I1', 'I2']));
  closeAll();
  act(() => revealActivity({ key: 'I2', workspace: 'hive' }));
  expect(readMonitorFocus().focused).toBe('I2');
  expect(readMonitorView().sections.activities.isOpen).toBe(false);
  expect(scrolled).not.toHaveBeenCalled();
});

test('one out of view has its section and its workspace opened, and its row scrolled to and focused (#984)', () => {
  draw();
  closeAll();
  act(() => revealActivity({ key: 'I2', workspace: 'hive' }));
  expect(readMonitorView().sections.activities.isOpen).toBe(true);
  expect(readMonitorView().collapsedWorkspaces).toEqual([]);
  expect(scrolled).toHaveBeenCalledWith('I2', { block: 'nearest' });
  expect(screen.getByRole('button', { name: /^#2 Task 2/ })).toHaveFocus();
});

test('an activity no longer listed changes no focus (#984)', () => {
  draw();
  act(() => revealActivity({ key: 'gone', workspace: 'hive' }));
  expect(scrolled).not.toHaveBeenCalled();
  expect(document.body).toHaveFocus();
});
