import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import type { SettingsView } from '@/lib/settings-sections';
import { json } from './plugins-fixtures';
import { CONFIGURED, stubVariables, VARIABLES_READ, type VariablesServer } from './variables-fixtures';

// #1262: a variable edited, created and removed in Settings
let server: VariablesServer;
const open = (view: SettingsView = { section: 'variables' }, onCancel = vi.fn()) => render(<Settings info={CONFIGURED} view={view} onSaved={vi.fn()} onCancel={onCancel} />);
const row = async (name: string) => within(await screen.findByRole('list', { name: 'variables' })).getByRole('listitem', { name });
const edit = async (name: string) => {
  await userEvent.click(within(await row(name)).getByRole('button'));
  return screen.getByRole('form', { name: `edit ${name}` });
};
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  setLanguage('en');
  server = { read: VARIABLES_READ, calls: [] };
  stubVariables(server);
});
afterEach(() => vi.unstubAllGlobals());

test('the form takes the row\'s place with the focus on its first value; a save sends the variable whole and gives the focus back to the row (#1262)', async () => {
  open();
  const form = await edit('previewHost');
  expect(within(form).getByRole('textbox', { name: 'global value' })).toHaveFocus();
  expect(form).toHaveTextContent('used inno template');
  await userEvent.type(within(form).getByRole('textbox', { name: 'value in hive-site' }), 'site.example.com');
  server.read = { ...VARIABLES_READ, variables: { ...VARIABLES_READ.variables, 'hive-site': { fixTries: 0, previewHost: 'site.example.com' } } };
  await press('save');
  expect(server.calls).toEqual([['PUT', '/api/variables/previewHost', { definition: { type: 'text' }, global: 'preview.example.com', workspaces: { 'hive-site': 'site.example.com' } }]]);
  await waitFor(async () => expect(within(await row('previewHost')).getByRole('button')).toHaveFocus());
  expect(await row('previewHost')).toHaveTextContent('hive-sitesite.example.comworkspace value');
});

test('the Hive\'s variable offers its values only, its own named where the global one is empty (#1262)', async () => {
  open();
  const form = await edit('featureFlags');
  expect(within(form).getByRole('combobox', { name: 'global value' })).toHaveTextContent("use the Hive's: none");
  expect(form).toHaveTextContent("it is the Hive's and updates itself; only the values are yours.");
  expect(form).toHaveTextContent('list · none, always');
  expect(form).toHaveTextContent('plan (line 12), plan · mine (line 14), spec (lines 9, 20)');
  for (const name of ['remove', 'number']) expect(within(form).queryByRole('button', { name })).not.toBeInTheDocument();
  expect(within(form).queryByRole('switch')).not.toBeInTheDocument();
});

test('a new variable is typed, refused by name with the focus there, then created (#1262)', async () => {
  server.write = (_method, name) => (name === 'fork' ? json({ error: 'x', code: 'builtIn', field: 'name' }, 400) : json({ ok: true }));
  open();
  await screen.findByRole('list', { name: 'variables' });
  await press('+ variable');
  const form = screen.getByRole('form', { name: 'new variable' });
  const name = within(form).getByRole('textbox', { name: 'name' });
  expect(name).toHaveFocus();
  await userEvent.type(name, 'fork');
  await press('number');
  await userEvent.type(within(form).getByRole('textbox', { name: 'minimum' }), '2');
  await userEvent.type(within(form).getByRole('textbox', { name: 'global value' }), '1');
  expect(form).toHaveTextContent('below 2');
  expect(within(form).getByRole('button', { name: 'create' })).toBeDisabled();
  await userEvent.type(within(form).getByRole('textbox', { name: 'global value' }), '2');
  await press('create');
  expect(await within(form).findByText('fork is a built-in variable')).toBeInTheDocument();
  expect(name).toHaveFocus();
  await userEvent.clear(name);
  await userEvent.type(name, 'tries');
  await press('create');
  expect(server.calls.at(-1)).toEqual(['PUT', '/api/variables/tries', { create: true, definition: { type: 'integer', min: 2 }, global: 12, workspaces: {} }]);
  await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
});

test('a form left with changes keeps them, the row says so, and leaving Settings asks first (#1262)', async () => {
  const onCancel = vi.fn();
  open({ section: 'variables' }, onCancel);
  await userEvent.type(within(await edit('previewHost')).getByRole('textbox', { name: 'value in agent-hive' }), 'mine');
  await edit('e2eCommand');
  expect(await row('previewHost')).toHaveTextContent('unsaved changes');
  expect(within(await edit('previewHost')).getByRole('textbox', { name: 'value in agent-hive' })).toHaveValue('mine');
  await userEvent.click(screen.getByRole('button', { name: t('settings.back') }));
  expect(onCancel).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  await press('cancel');
  await userEvent.click(screen.getByRole('button', { name: t('settings.back') }));
  expect(onCancel).toHaveBeenCalledOnce();
});

test('a save that failed keeps what was typed and says where the detail is (#1262)', async () => {
  server.write = () => json({ error: 'x' }, 500);
  open();
  const form = await edit('previewHost');
  await userEvent.type(within(form).getByRole('textbox', { name: 'value in agent-hive' }), 'mine');
  await press('save');
  expect(await within(form).findByText(/^previewHost could not be saved\./)).toBeInTheDocument();
  expect(within(form).getByRole('textbox', { name: 'value in agent-hive' })).toHaveValue('mine');
});

test('a removal names who still reads the variable, and the next row takes the focus (#1262)', async () => {
  open();
  await edit('e2eCommand');
  await press('remove');
  const dialog = await screen.findByRole('alertdialog', { name: 'Remove e2eCommand' });
  expect(dialog).toHaveTextContent('still used by: a protocol passage (line 4).');
  server.read = { ...VARIABLES_READ, definitions: VARIABLES_READ.definitions.filter((v) => v.name !== 'e2eCommand') };
  await userEvent.click(within(dialog).getByRole('button', { name: 'remove' }));
  expect(server.calls).toEqual([['DELETE', '/api/variables/e2eCommand', undefined]]);
  await waitFor(async () => expect(within(await row('previewHost')).getByRole('button')).toHaveFocus());
});

test('Settings opens on a variable\'s form, and on a new one with the name nobody defined (#1262)', async () => {
  const { unmount } = open({ section: 'variables', variable: 'e2eCommand' });
  expect(await screen.findByRole('form', { name: 'edit e2eCommand' })).toBeInTheDocument();
  unmount();
  open({ section: 'variables', variable: 'ghost' });
  expect(within(await screen.findByRole('form', { name: 'new variable' })).getByRole('textbox', { name: 'name' })).toHaveValue('ghost');
});
