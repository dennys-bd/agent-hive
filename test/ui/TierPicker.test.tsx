import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setTier } from '../../src/template-edit';
import type { CatalogueItem } from '../../src/types';
import { setLanguage } from '@/i18n';
import { FakeEditor, resetMonacoFakes } from './monaco-fake';
import { CATALOGUE, type ItemsServer, json, readOf, type SaveBody, SPEC_TEXT, stubItems, versionOf, withVersion } from './plugins-fixtures';
import { PluginsWindow } from './skill-editor-harness';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

// #1132: architect.md with the given header lines between its description and its closing fence
const agentText = (...lines: string[]): string => ['---', 'name: architect', 'description: designs', ...lines, '---', '# architect', ''].join('\n');
const PLAIN = agentText();
const ID = 'hive:architect';
const WITH_MINE: CatalogueItem[] = CATALOGUE.map((i) => (i.id === ID ? { ...i, state: 'customized', versions: [versionOf('mine')] } : i));
const STAGE_NOTE = 'numa etapa que roda este especialista como sessão, vale o modelo da etapa só quando a etapa ou o modelo padrão do agente nomeia um; senão, o do tier.';
const READ_ONLY = 'a original não é editável: abra a sua versão para mudar o tier.';

const view = (): FakeEditor => FakeEditor.all.at(-1)!;
const tiers = (): HTMLElement => screen.getByRole('radiogroup', { name: 'tier de modelo' });
const tier = (name: string): HTMLElement => within(tiers()).getByRole('radio', { name });
const checked = (): string[] => within(tiers()).getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent ?? '');
const original = (text: string): ItemsServer => ({ catalogue: CATALOGUE, reads: { [`${ID}@`]: readOf(ID, null, { 'architect.md': text }) } });
const versioned = (mine: string, shipped: string): ItemsServer => ({
  catalogue: WITH_MINE, reads: { [`${ID}@mine`]: readOf(ID, 'mine', { 'architect.md': mine }), [`${ID}@`]: readOf(ID, null, { 'architect.md': shipped }) },
});
// A save answers mine and lists it, as the store does after the first save of an original
const savingTo = (server: ItemsServer, saves: SaveBody[]) => (_id: string, body: SaveBody): Response => {
  saves.push(body);
  const read = readOf(ID, 'mine', { [body.path]: body.text });
  server.reads = { ...server.reads, [`${ID}@mine`]: read };
  server.catalogue = withVersion(server.catalogue, ID, 'mine');
  return json(read);
};

async function openArchitect(text: string): Promise<void> {
  fireEvent.click(await within(screen.getByRole('navigation', { name: 'Plugins' })).findByRole('button', { name: /^especialistas/ }));
  fireEvent.click(await within(await screen.findByRole('region', { name: 'especialistas' })).findByRole('button', { name: /^architect/ }));
  await waitFor(() => expect(view().model.getValue()).toBe(text));
}

beforeEach(() => {
  setLanguage('pt');
  resetMonacoFakes();
});
afterEach(() => vi.unstubAllGlobals());

test('a specialist with no tier: shows the three values, default checked, its line and the stage note; no original line (#1132)', async () => {
  stubItems(original(PLAIN));
  render(<PluginsWindow />);
  await openArchitect(PLAIN);
  expect(within(tiers()).getAllByRole('radio').map((r) => r.textContent)).toEqual(['cheap', 'default', 'strong']);
  expect(checked()).toEqual(['default']);
  expect(screen.getByText('default (o modelo da sessão)')).toBeInTheDocument();
  expect(screen.getByText(STAGE_NOTE)).toBeInTheDocument();
  expect(screen.queryByText(/^original: /)).not.toBeInTheDocument();
  expect(screen.queryByText(READ_ONLY)).not.toBeInTheDocument();
  expect(tier('cheap')).toBeEnabled();
});

test('picking cheap on a clean buffer sends one save carrying tier: cheap, and the reread shows cheap with its line (#1132)', async () => {
  const user = userEvent.setup();
  const saves: SaveBody[] = [];
  const server = original(PLAIN);
  server.save = savingTo(server, saves);
  stubItems(server);
  render(<PluginsWindow />);
  await openArchitect(PLAIN);
  await user.click(tier('cheap'));
  await waitFor(() => expect(saves).toEqual([{ version: null, path: 'architect.md', text: agentText('tier: cheap') }]));
  await waitFor(() => expect(checked()).toEqual(['cheap']));
  expect(screen.getByText('roda no modelo cheap de cada agente, definido em configurações › execução › agentes.')).toBeInTheDocument();
});

test('picking cheap on a dirty buffer sends no save and puts the key in the buffer (#1132)', async () => {
  const user = userEvent.setup();
  const saves: SaveBody[] = [];
  const server = original(PLAIN);
  server.save = savingTo(server, saves);
  stubItems(server);
  render(<PluginsWindow />);
  await openArchitect(PLAIN);
  const typed = `${PLAIN}typed\n`;
  act(() => view().model.type(typed));
  await user.click(tier('cheap'));
  const expected = setTier(typed, 'cheap');
  if (!expected.ok) throw new Error(expected.error.message);
  await waitFor(() => expect(view().model.getValue()).toBe(expected.text));
  expect(saves).toEqual([]);
  expect(checked()).toEqual(['cheap']);
});

test('a hand-written model: with no tier shows default and the line naming the model in mono, in place of the default line (#1132)', async () => {
  const text = agentText('model: sonnet');
  stubItems(original(text));
  render(<PluginsWindow />);
  await openArchitect(text);
  expect(checked()).toEqual(['default']);
  const model = screen.getByText('sonnet', { selector: 'code' });
  expect(model).toHaveClass('font-mono');
  expect(model.parentElement).toHaveTextContent('este arquivo fixa model: sonnet, que vale para claude. escolher cheap ou strong o descarta.');
  expect(screen.queryByText('default (o modelo da sessão)')).not.toBeInTheDocument();
  expect(screen.getByText(STAGE_NOTE)).toBeInTheDocument();
});

// Kept ahead of the test that opens the version menu: in jsdom a Radix toggle group may not answer after a Radix menu opened (VariablesPane.test.tsx)
test('"view as" a workspace disables the control, the checked value still shown (#1132)', async () => {
  const user = userEvent.setup();
  const text = agentText('tier: strong');
  stubItems(original(text));
  render(<PluginsWindow />);
  await openArchitect(text);
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  await waitFor(() => expect(view().readOnly).toBe(true));
  for (const name of ['cheap', 'default', 'strong']) expect(tier(name)).toBeDisabled();
  expect(checked()).toEqual(['strong']);
  expect(screen.queryByText(READ_ONLY)).not.toBeInTheDocument();
});

test('a version of an original with tier: strong shows original: strong beside its own choice; default writes tier: default (#1132)', async () => {
  const user = userEvent.setup();
  const saves: SaveBody[] = [];
  const server = versioned(agentText('tier: cheap'), agentText('tier: strong'));
  server.save = savingTo(server, saves);
  stubItems(server);
  render(<PluginsWindow />);
  await openArchitect(agentText('tier: cheap'));
  expect(await screen.findByText('original: strong')).toBeInTheDocument();
  expect(checked()).toEqual(['cheap']);
  await user.click(tier('default'));
  await waitFor(() => expect(saves).toEqual([{ version: 'mine', path: 'architect.md', text: agentText('tier: default') }]));
});

test('the read-only original disables the control and says to open your version (#1132)', async () => {
  const user = userEvent.setup();
  stubItems(versioned(agentText('tier: cheap'), agentText('tier: strong')));
  render(<PluginsWindow />);
  await openArchitect(agentText('tier: cheap'));
  // the keyboard opens it: after the earlier tests' toggle clicks, user-event's click cannot open a Radix menu in this jsdom file
  within(screen.getByTestId('head')).getByRole('button', { name: 'mine' }).focus();
  await user.keyboard('{Enter}');
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitemcheckbox', { name: /^original da hive/ }));
  await waitFor(() => expect(view().readOnly).toBe(true));
  await waitFor(() => expect(checked()).toEqual(['strong']));
  for (const name of ['cheap', 'default', 'strong']) expect(tier(name)).toBeDisabled();
  expect(screen.getByText(READ_ONLY)).toBeInTheDocument();
  expect(screen.queryByText(/^original: /)).not.toBeInTheDocument();
});

test('a skill\'s editor has no tier control (#1132)', async () => {
  stubItems({ catalogue: CATALOGUE, reads: { 'hive:new-spec@': readOf('hive:new-spec', null, { 'SKILL.md': SPEC_TEXT }) } });
  render(<PluginsWindow />);
  fireEvent.click(await within(await screen.findByRole('region', { name: 'skills' })).findByRole('button', { name: /^new-spec/ }));
  await waitFor(() => expect(view().model.getValue()).toBe(SPEC_TEXT));
  expect(screen.queryByRole('radiogroup', { name: 'tier de modelo' })).not.toBeInTheDocument();
  expect(screen.queryByText('tier de modelo')).not.toBeInTheDocument();
});
