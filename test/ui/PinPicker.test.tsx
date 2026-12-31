import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { PinPicker } from '@/components/monitor/PinPicker';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { readMonitorView, updateMonitorView, withPin } from '@/lib/monitor-view';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';

// fixar atividade (#965). The fixture lists both locals, hive's and site's, then #1 working and #2 asleep in hive and #3 in site
beforeEach(() => setLanguage('pt'));

async function openPicker(activities: readonly Activity[] = MONITOR_ACTIVITIES) {
  const user = userEvent.setup();
  const onPicked = vi.fn();
  render(<PinPicker activities={activities} onPicked={onPicked}><button type="button">abrir</button></PinPicker>);
  await user.click(screen.getByRole('button', { name: 'abrir' }));
  return { user, onPicked };
}
const names = (): (string | null)[] => screen.queryAllByRole('option').map((option) => within(option).getByTitle(/./).getAttribute('title'));

test('it opens on its field and lists what is not pinned, in the order given, each with its status in its colour (#965)', async () => {
  updateMonitorView((view) => withPin(view, 'I3'));
  await openPicker();
  expect(screen.getByRole('combobox', { name: 'buscar atividade' })).toHaveFocus();
  expect(names()).toEqual(['local', 'local', '#1 Task 1', '#2 Task 2']);
  expect(within(screen.getAllByRole('option')[2]).getByText('trabalhando')).toHaveClass('text-working');
  expect(within(screen.getAllByRole('option')[3]).getByText('dormindo')).toHaveClass('text-muted-foreground');
});

test('the text matches the name and the workspace, nothing else, and says when nothing does (#965)', async () => {
  const { user } = await openPicker();
  await user.keyboard('TASK 2');
  expect(names()).toEqual(['#2 Task 2']);
  await user.clear(screen.getByRole('combobox'));
  await user.keyboard('site');
  expect(names()).toEqual(['local', '#3 Task 3']);
  await user.clear(screen.getByRole('combobox'));
  await user.keyboard('I2'); // the activity's key is no text of the row
  expect(names()).toEqual([]);
  expect(screen.getByText('nada encontrado para "I2"')).toBeInTheDocument();
});

test('with everything pinned it says so (#965)', async () => {
  await openPicker([]);
  expect(screen.getByText('nenhuma atividade para fixar')).toBeInTheDocument();
});

test('a click and Enter pin, close and say which; the keyboard does not go back to the trigger (#965)', async () => {
  const { user, onPicked } = await openPicker();
  await user.click(screen.getAllByRole('option')[3]);
  expect(readMonitorView().pins).toEqual([{ activity: 'I2', size: '1x1' }]);
  expect(onPicked).toHaveBeenCalledExactlyOnceWith('I2');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await new Promise((resolve) => { setTimeout(resolve, 5); }); // Radix hands the focus back in a timer
  expect(screen.getByRole('button', { name: 'abrir' })).not.toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'abrir' }));
  await user.keyboard('task 3{Enter}');
  expect(onPicked).toHaveBeenLastCalledWith('I3');
});

test('Escape closes it, pins nothing and gives the keyboard back to the trigger (#965)', async () => {
  const { user, onPicked } = await openPicker();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'abrir' })).toHaveFocus());
  expect(onPicked).not.toHaveBeenCalled();
  expect(readMonitorView().pins).toEqual([]);
});

test('the switch under the list turns fixar sozinho on and off, by click, Enter and Space, and picks no row (#967)', async () => {
  const { user, onPicked } = await openPicker();
  const toggle = screen.getByRole('switch', { name: 'fixar sozinho o que precisa de você' });
  expect(toggle).not.toBeChecked();
  await user.click(toggle);
  expect(readMonitorView().autoPin).toBe(true);
  expect(toggle).toBeChecked();
  await user.keyboard('{Enter}');
  expect(readMonitorView().autoPin).toBe(false);
  await user.keyboard(' ');
  expect(readMonitorView().autoPin).toBe(true);
  expect(onPicked).not.toHaveBeenCalled();
  expect(readMonitorView().pins).toEqual([]);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});
