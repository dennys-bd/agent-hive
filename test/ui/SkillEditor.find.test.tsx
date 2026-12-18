import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { FakeEditor, resetMonacoFakes } from './monaco-fake';
import { BUILD_TEXT, CATALOGUE, readOf, stubItems } from './plugins-fixtures';
import { PluginsWindow } from './skill-editor-harness';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const BUILD = readOf('hive:build', 'mine', { 'SKILL.md.liquid': BUILD_TEXT, 'scripts/slice.py': 'print(1)\n' });
const view = (): FakeEditor => FakeEditor.all.at(-1)!;
const pressFind = (): void => { fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true }); };
const pressMode = (): void => { fireEvent.keyDown(window, { key: 'T', code: 'KeyT', ctrlKey: true, altKey: true, shiftKey: true }); };
const pressedMode = (): string | null => within(screen.getByRole('group', { name: 'modo' })).getByRole('button', { pressed: true }).textContent;
const search = (): HTMLElement => screen.getByRole('searchbox', { name: 'buscar' });
async function open(): Promise<void> {
  stubItems({ catalogue: CATALOGUE, reads: { 'hive:build@mine': BUILD } });
  render(<PluginsWindow />);
  fireEvent.click(await within(await screen.findByRole('region', { name: 'skills' })).findByRole('button', { name: /^build/ }));
  await waitFor(() => expect(view().hiddenAreas.length).toBeGreaterThan(0));
}

beforeEach(() => {
  setLanguage('pt');
  resetMonacoFakes();
});
afterEach(() => vi.unstubAllGlobals());

test("Ctrl+F opens the find of the open item's text, from the sidebar too, in the template and under ver como; the sidebar's search keeps out (#1233)", async () => {
  const user = userEvent.setup();
  await open();
  pressFind();
  expect([view().ran, document.activeElement === search()]).toEqual([['actions.find'], false]);
  const template = view();
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  await waitFor(() => expect([view() === template, view().readOnly]).toEqual([false, true]));
  search().focus();
  fireEvent.keyDown(search(), { key: 'f', code: 'KeyF', ctrlKey: true });
  expect([template.ran, view().ran]).toEqual([['actions.find'], ['actions.find']]);
});

test("with no item open Ctrl+F focuses the sidebar's search; with Settings open over an item it opens no find (#1233, #689)", async () => {
  stubItems({ catalogue: CATALOGUE, reads: { 'hive:build@mine': BUILD } });
  const { unmount } = render(<PluginsWindow />);
  await screen.findByRole('region', { name: 'skills' });
  pressFind();
  expect(search()).toHaveFocus();
  unmount();
  await open();
  const page = document.body.appendChild(document.createElement('div'));
  page.setAttribute('data-settings-page', '');
  pressFind();
  page.remove();
  expect(view().ran).toEqual([]);
});

test('Ctrl+Alt+Shift+T switches visual and text and back; under ver como and in a file with no map it changes nothing (#1233)', async () => {
  const user = userEvent.setup();
  await open();
  pressMode();
  expect(pressedMode()).toBe('texto');
  pressMode();
  expect(pressedMode()).toBe('visual');
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  pressMode();
  await user.click(screen.getByRole('radio', { name: 'template' }));
  expect(pressedMode()).toBe('visual');
  fireEvent.click(screen.getByRole('tab', { name: 'slice.py' }));
  pressMode();
  fireEvent.click(screen.getByRole('tab', { name: 'SKILL.md.liquid' }));
  expect(pressedMode()).toBe('visual');
});
