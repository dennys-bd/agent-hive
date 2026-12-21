import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { FakeEditor, resetMonacoFakes } from './monaco-fake';
import { CATALOGUE, type ItemsServer, json, LINT_INPUT, readOf, type SaveBody, stubItems, VARS_ORIGINAL, VARS_TEXT } from './plugins-fixtures';
import { PluginsWindow } from './skill-editor-harness';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const BUILD = readOf('hive:build', 'mine', { 'SKILL.md.liquid': VARS_TEXT });
const ORIGINAL = readOf('hive:build', null, { 'SKILL.md': VARS_ORIGINAL });
const serverOf = (extra: Partial<ItemsServer> = {}): ItemsServer => ({ catalogue: CATALOGUE, reads: { 'hive:build@mine': BUILD, 'hive:build@': ORIGINAL }, ...extra });
const view = (): FakeEditor => FakeEditor.all.at(-1)!;
const pane = (): HTMLElement => screen.getByRole('list', { name: 'variáveis' });
const row = (name: string): HTMLElement => within(pane()).getByRole('listitem', { name });
async function open(name: string): Promise<void> {
  fireEvent.click(await within(await screen.findByRole('region', { name: 'skills' })).findByRole('button', { name: new RegExp(`^${name}`) }));
  await waitFor(() => expect(view().hiddenAreas.length).toBeGreaterThan(0));
  await waitFor(() => expect(within(row('delivery')).getByText('do Hive')).toBeInTheDocument()); // the original is read
}

beforeEach(() => {
  setLanguage('pt');
  resetMonacoFakes();
});
afterEach(() => vi.unstubAllGlobals());

test('the open file\'s header lists the cards, each with what the lint found, and nothing in it can be edited (#1262)', async () => {
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  expect(within(pane()).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['delivery', 'e2eCommand', 'reviewDepth', 'testCommand']);
  await waitFor(() => expect(within(row('e2eCommand')).getByText('falta · sem valor em agent-hive')).toHaveClass('text-destructive'));
  expect(within(row('reviewDepth')).getByText('no cabeçalho e nunca usada')).toHaveClass('text-waiting');
  expect(within(row('delivery')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['tirar delivery do cabeçalho', 'editar delivery em configurações']);
  expect(screen.queryByRole('region', { name: 'embutidas' })).not.toBeInTheDocument();
});

test('a header that does not parse shows its line in place of the list (#321, decision 22)', async () => {
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  act(() => view().model.type(VARS_TEXT.replace('name: build', 'name: [build')));
  expect(await screen.findByText(/^o cabeçalho tem um erro: veja a linha \d+$/)).toBeInTheDocument();
  expect(screen.queryByRole('list', { name: 'variáveis' })).not.toBeInTheDocument();
});

test("a card's finding is the editor's annotation: a dismissed one is gone from it (#327)", async () => {
  const key = 'SKILL.md.liquid\0unused\0unused variable reviewDepth\0  - reviewDepth';
  stubItems(serverOf({ dismissed: { 'hive:build@mine': [key] } }));
  render(<PluginsWindow />);
  await open('build');
  await waitFor(() => expect(within(row('reviewDepth')).queryByText('no cabeçalho e nunca usada')).not.toBeInTheDocument());
  expect(await within(row('e2eCommand')).findByText('falta · sem valor em agent-hive')).toBeInTheDocument();
});

test('a listed name Settings does not define says so once, however many lines read it (#1262)', async () => {
  stubItems(serverOf({ lintInput: { ...LINT_INPUT, definitions: LINT_INPUT.definitions.filter((v) => v.name !== 'testCommand') } }));
  render(<PluginsWindow />);
  await open('build');
  act(() => view().model.type(`${VARS_TEXT}Again: {{ testCommand }}.\n`));
  await waitFor(() => expect(within(row('testCommand')).getAllByText('não existe em configurações')).toHaveLength(1));
  expect(within(row('testCommand')).getByRole('button', { name: 'não existe em configurações' })).toHaveClass('text-destructive');
});

test('view as a workspace switches the editor to its preview and "template" switches back, with the list under the select (#321, decision 4)', async () => {
  const user = userEvent.setup();
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  expect(screen.getByText('escolha um workspace para ver o texto como ele recebe.')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  await waitFor(() => expect(view().readOnly).toBe(true));
  expect(screen.getByRole('tab', { selected: true })).toHaveTextContent(/^SKILL\.md$/);
  expect(screen.getByRole('radio', { name: 'hive-site' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByText(/^variáveis resolvidas .* é o que hive-site recebe\.$/)).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: 'template' }));
  await waitFor(() => expect(view().readOnly).toBe(false));
  expect(view().model.getValue()).toBe(VARS_TEXT);
  expect(row('delivery')).toBeInTheDocument();
});

test('a file that is not markdown has no variables (#321, decision 3)', async () => {
  stubItems(serverOf({ reads: { 'hive:build@mine': readOf('hive:build', 'mine', { 'SKILL.md.liquid': VARS_TEXT, 'scripts/slice.py': 'print(1)\n' }), 'hive:build@': ORIGINAL } }));
  render(<PluginsWindow />);
  await open('build');
  fireEvent.click(screen.getByRole('tab', { name: 'slice.py' }));
  expect(await screen.findByText('nenhuma variável neste arquivo')).toBeInTheDocument();
  expect(screen.queryByRole('list', { name: 'variáveis' })).not.toBeInTheDocument();
});

test('a name taken out of a clean text is saved at once, and "view as" turns both edits off (#1262)', async () => {
  const user = userEvent.setup();
  const saves: SaveBody[] = [];
  stubItems(serverOf({ save: (_id, body) => { saves.push(body); return json(readOf('hive:build', 'mine', { 'SKILL.md.liquid': body.text })); } }));
  render(<PluginsWindow />);
  await open('build');
  await user.click(within(row('reviewDepth')).getByRole('button', { name: 'tirar reviewDepth do cabeçalho' }));
  await waitFor(() => expect(saves.map((save) => save.text)).toEqual([VARS_TEXT.replace('  - reviewDepth\n', '')]));
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  expect(screen.getByRole('button', { name: '+ variável' })).toBeDisabled();
  expect(within(row('delivery')).getByRole('button', { name: 'tirar delivery do cabeçalho' })).toBeDisabled();
});
