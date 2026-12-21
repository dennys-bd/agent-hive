import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import type { SettingsView } from '@/lib/settings-sections';
import { FakeEditor, resetMonacoFakes } from './monaco-fake';
import { CATALOGUE, readOf, stubItems, VALUED, VARS_ORIGINAL, VARS_TEXT } from './plugins-fixtures';
import { PluginsWindow } from './skill-editor-harness';
import { CONFIGURED, stubVariables, VARIABLES_READ, type VariablesServer } from './variables-fixtures';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

// #1262: from a template's column to a variable's form and back, over App's layout: the plugins view stays mounted under Settings
const ROUTES = /^\/(api\/variables|settings\/|worktrees)/;
let server: VariablesServer;
function Window() {
  const [view, setView] = useState<SettingsView>();
  return (
    <>
      <OpenSettingsContext.Provider value={setView}><div inert={view !== undefined}><PluginsWindow /></div></OpenSettingsContext.Provider>
      {view && <Settings info={CONFIGURED} view={view} onSaved={vi.fn()} onCancel={() => setView(undefined)} />}
    </>
  );
}
const page = () => within(document.querySelector<HTMLElement>('[data-settings-page]')!);
const text = (): string => FakeEditor.all.at(-1)!.model.getValue();
const column = async () => within(await screen.findByRole('list', { name: 'variables' }));

// By the keyboard: in jsdom the click's own focus move lands outside the menu Radix has just focused, and closes it
async function openMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  screen.getByRole('button', { name: '+ variable' }).focus();
  await user.keyboard('{Enter}');
}

async function openBuild(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  render(<Window />);
  await user.click(await within(await screen.findByRole('region', { name: 'skills' })).findByRole('button', { name: /^build/ }));
  await waitFor(() => expect(screen.getAllByText("the Hive's").length).toBeGreaterThan(0)); // the definitions are read
}

beforeEach(() => {
  setLanguage('en');
  resetMonacoFakes();
  stubItems({ catalogue: CATALOGUE, lintInput: VALUED, reads: { 'hive:build@mine': readOf('hive:build', 'mine', { 'SKILL.md.liquid': VARS_TEXT }), 'hive:build@': readOf('hive:build', null, { 'SKILL.md': VARS_ORIGINAL }) } });
  const items = globalThis.fetch;
  server = { read: VARIABLES_READ, calls: [] };
  stubVariables(server);
  const variables = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn((path: string, init?: RequestInit) => (ROUTES.test(path) ? variables : items)(path, init)));
});
afterEach(() => vi.unstubAllGlobals());

test('a card opens its variable in Settings, whose way back names the template, and the unsaved text is still there (#1262)', async () => {
  const user = userEvent.setup();
  await openBuild(user);
  act(() => FakeEditor.all.at(-1)!.model.type(`${VARS_TEXT}Not saved.\n`));
  await user.click((await column()).getByRole('button', { name: 'edit e2eCommand in Settings' }));
  expect(await page().findByRole('form', { name: 'edit e2eCommand' })).toBeInTheDocument();
  await user.click(page().getByRole('button', { name: 'build' }));
  expect(document.querySelector('[data-settings-page]')).toBeNull();
  expect(text()).toBe(`${VARS_TEXT}Not saved.\n`);
});

test('a variable created on the way enters the header once saved, and cancelling adds nothing (#1262)', async () => {
  const user = userEvent.setup();
  await openBuild(user);
  act(() => FakeEditor.all.at(-1)!.model.type(`${VARS_TEXT}Not saved.\n`));
  const create = async (): Promise<HTMLElement> => {
    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'create in Settings' }));
    return page().findByRole('form', { name: 'new variable' });
  };
  expect(await create()).toHaveTextContent("once created, it also enters build's header.");
  await user.click(page().getByRole('button', { name: 'cancel' }));
  await user.click(page().getByRole('button', { name: 'build' }));
  expect(text()).toBe(`${VARS_TEXT}Not saved.\n`);

  const form = await create();
  await user.type(within(form).getByRole('textbox', { name: 'name' }), 'previewUrl');
  await user.click(page().getByRole('button', { name: 'create' }));
  await waitFor(() => expect(server.calls.map(([method, path]) => [method, path])).toEqual([['PUT', '/api/variables/previewUrl']]));
  await waitFor(() => expect(text()).toBe(`${VARS_TEXT.replace('  - testCommand\n', '  - testCommand\n  - previewUrl\n')}Not saved.\n`));
});

test('a variable whose save was refused does not enter the header (#1262)', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server.write = () => new Response(JSON.stringify({ error: 'x' }), { status: 500, headers: { 'content-type': 'application/json' } });
  const user = userEvent.setup();
  await openBuild(user);
  await openMenu(user);
  await user.click(await screen.findByRole('menuitem', { name: 'create in Settings' }));
  await user.type(await page().findByRole('textbox', { name: 'name' }), 'previewUrl');
  await user.click(page().getByRole('button', { name: 'create' }));
  expect(await page().findByText(/^previewUrl could not be saved\./)).toBeInTheDocument();
  expect(text()).toBe(VARS_TEXT);
});
