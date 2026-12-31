import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MonitorEmpty } from '@/components/monitor/MonitorEmpty';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { type MonitorFilter, readMonitorView, updateMonitorView, withFilter } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { asleepTask, liveTask, S1, S2 } from './monitor-panel-harness';

// What the monitor says when a filter has nothing to show (#965)
beforeEach(() => setLanguage('pt'));
afterEach(() => setShortcuts({}));

const empty = (filter: MonitorFilter, activities: readonly Activity[] = [], onPicked = vi.fn()) => <MonitorEmpty filter={filter} activities={activities} onPicked={onPicked} />;
const buttons = (): (string | null)[] => screen.getAllByRole('button').map((button) => button.textContent);

test('nothing pinned: where the pin is, with the sidebar\'s key as bound now, and how many are active (#965)', () => {
  const [one, other, asleep] = [liveTask('I1', 'W1', S1), liveTask('I2', 'W2', S2), asleepTask('I3', S1)];
  const { rerender } = render(empty('pinned', [asleep]));
  expect(screen.getByText('Nenhuma atividade fixada')).toBeInTheDocument();
  expect(screen.getByText('fixe pelo alfinete na lateral (Ctrl+Shift+B) ou em organizar.')).toBeInTheDocument();
  expect(buttons()).toEqual(['fixar atividade', 'ver todas ativas']);
  rerender(empty('pinned', [one, asleep]));
  expect(screen.getByText('fixe pelo alfinete na lateral (Ctrl+Shift+B) ou em organizar. 1 atividade está ativa agora.')).toBeInTheDocument();
  setShortcuts({ toggleLeft: null });
  rerender(empty('pinned', [one, other, asleep]));
  expect(screen.getByText('fixe pelo alfinete na lateral ou em organizar. 2 atividades estão ativas agora.')).toBeInTheDocument();
});

test('nothing needs the user, and nothing active: the title, the line and the way back to the pinned (#965)', () => {
  const { rerender } = render(empty('needsYou'));
  expect(screen.getByText('Nada precisa de você agora')).toBeInTheDocument();
  expect(screen.getByText('uma pergunta ou uma aprovação aparece aqui, fixada ou não.')).toBeInTheDocument();
  expect(buttons()).toEqual(['ver fixadas']);
  rerender(empty('active'));
  expect(screen.getByText('Nenhuma atividade ativa')).toBeInTheDocument();
  expect(screen.getByText('todas estão dormindo.')).toBeInTheDocument();
  expect(buttons()).toEqual(['ver fixadas']);
});

test('the buttons act: ver todas ativas, ver fixadas, and fixar atividade opens the picker (#965)', async () => {
  const user = userEvent.setup();
  const onPicked = vi.fn();
  const { rerender } = render(empty('pinned', [liveTask('I1', 'W1', S1)], onPicked));
  await user.click(screen.getByRole('button', { name: 'fixar atividade' }));
  await user.click(screen.getByRole('option'));
  expect(onPicked).toHaveBeenCalledExactlyOnceWith('I1');
  await user.click(screen.getByRole('button', { name: 'ver todas ativas' }));
  expect(readMonitorView().filter).toBe('active');
  updateMonitorView((view) => withFilter(view, 'needsYou'));
  rerender(empty('needsYou'));
  await user.click(screen.getByRole('button', { name: 'ver fixadas' }));
  expect(readMonitorView().filter).toBe('pinned');
});

test('the same in English (#965)', () => {
  setLanguage('en');
  render(empty('pinned', [liveTask('I1', 'W1', S1)]));
  expect(screen.getByText('pin with the pin in the sidebar (Ctrl+Shift+B) or in organize. 1 activity is active now.')).toBeInTheDocument();
  expect(buttons()).toEqual(['pin activity', 'see all active']);
});
