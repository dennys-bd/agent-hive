import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { FakeEditor, resetMonacoFakes } from './monaco-fake';
import { BUILD_TEXT, CATALOGUE, type ItemsServer, json, readOf, stubItems } from './plugins-fixtures';
import { PluginsWindow } from './skill-editor-harness';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const BUILD = readOf('hive:build', 'mine', { 'SKILL.md.liquid': BUILD_TEXT, 'scripts/slice.py': 'print(1)\n' });
const view = (): FakeEditor => FakeEditor.all.at(-1)!;
const pressFind = (): void => { fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true }); };
const pressMode = (): void => { fireEvent.keyDown(window, { key: 'T', code: 'KeyT', ctrlKey: true, altKey: true, shiftKey: true }); };
const pressedMode = (): string | null => within(screen.getByRole('group', { name: 'modo' })).getByRole('button', { pressed: true }).textContent;
const search = (): HTMLElement => screen.getByRole('searchbox', { name: 'buscar' });
const note = (): string => screen.getAllByRole('status')[0]!.textContent ?? '';
const type = (searchString: string, matchesPosition = 0): void => act(() => view().find.set({ searchString, matchesPosition, isRevealed: true })); // opening reports at once
async function open(extra: Partial<ItemsServer> = {}): Promise<void> {
  stubItems({ catalogue: CATALOGUE, reads: { 'hive:build@mine': BUILD }, ...extra });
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

// "build" is on lines 2 and 3 (the header) and 7; "delivery" on 5 (the header) and 14 (a marker)
test('the note counts the matches in hidden lines, waits for a pause in typing and stepping, and goes at once with the find (#1233)', async () => {
  await open();
  vi.useFakeTimers();
  try {
    type('build', 1);
    expect(note()).toBe('2 resultados em linhas escondidas, incluindo o atual');
    act(() => view().find.set({ matchesPosition: 3 }));
    act(() => vi.advanceTimersByTime(299));
    expect(note()).toBe('2 resultados em linhas escondidas, incluindo o atual');
    act(() => vi.advanceTimersByTime(1));
    expect(note()).toBe('2 resultados em linhas escondidas');
    act(() => view().find.set({ isReplaceRevealed: true }));
    expect(note()).toBe('2 resultados em linhas escondidas · substituir tudo as altera');
    act(() => view().find.set({ searchString: 'Stop at' }));
    act(() => vi.advanceTimersByTime(300));
    expect(note()).toBe('');
    type('build');
    act(() => view().find.set({ isRevealed: false }));
    expect(note()).toBe('');
  } finally { vi.useRealTimers(); }
});

test('the action shows the text mode with the find kept: the current match centred, the focus back in its field, the query not seeded again; so does the key (#1233)', async () => {
  await open();
  type('delivery', 2);
  expect(note()).toBe('os 2 resultados estão em linhas escondidas');
  fireEvent.click(screen.getByRole('button', { name: 'ver no modo texto' }));
  expect([pressedMode(), view().hiddenAreas, note(), view().centred]).toEqual(['texto', [], '', 14]);
  expect(view().find.starts).toMatchObject([{ seedSearchStringFromSelection: 'none', shouldFocus: 1 }]);
  expect(view().find.getState().searchString).toBe('delivery');
  pressMode();
  expect([pressedMode(), note(), view().find.starts.length]).toEqual(['visual', 'os 2 resultados estão em linhas escondidas', 2]);
  act(() => view().find.set({ isRevealed: false }));
  pressMode();
  expect(view().find.starts).toHaveLength(2); // a closed find stays closed
});

test("under ver como the note gives the reason and no action; leaving it drops the note with that view's find (#1233)", async () => {
  const user = userEvent.setup();
  await open();
  const template = view();
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  await waitFor(() => expect([view() === template, view().hiddenAreas.length > 0]).toEqual([false, true]));
  act(() => view().find.set({ searchString: '^$', isRegex: true, isRevealed: true })); // a marker line renders empty: only such a regex reaches it
  expect(note()).toBe('3 resultados em linhas escondidas · o preview não mostra as linhas de condição');
  expect(screen.queryByRole('button', { name: 'ver no modo texto' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: 'template' }));
  await waitFor(() => expect(note()).toBe(''));
});

test('a failed save keeps its line above the note, which stays next to the text (#1233)', async () => {
  await open({ save: () => json({ error: 'disk' }, 500) });
  type('build');
  act(() => view().model.type(`${BUILD_TEXT}More.\n`));
  act(() => view().onSave());
  const error = await screen.findByRole('alert');
  expect(error.compareDocumentPosition(screen.getByText('2 resultados em linhas escondidas', { selector: '[role=status]' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
