import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PluginsSidebar } from '@/components/plugins/PluginsSidebar';
import { usePlugins } from '@/hooks/use-plugins';
import { setLanguage } from '@/i18n';
import type { PanelId } from '@/lib/dock-layout';
import { WorkspaceColorsContext } from '@/lib/workspace-color';
import { CATALOGUE, json, OWN, stubFetch, WORKSPACES } from './plugins-fixtures';

function Sidebar({ activate = vi.fn(), isShown = true }: { activate?: (id: PanelId) => void; isShown?: boolean }) {
  const plugins = usePlugins(true);
  return (
    <>
      <PluginsSidebar plugins={plugins} workspaces={WORKSPACES} isShown={isShown} hasOpenItem={plugins.screen.kind === 'item'} activate={activate} />
      <button type="button" onClick={() => plugins.open({ kind: 'item', id: 'hive:build' })}>open-item</button>
      <button type="button" onClick={() => plugins.open({ kind: 'update', id: 'hive:plan', version: 'mine' })}>open-update</button>
      <output data-testid="screen">{JSON.stringify(plugins.screen)}</output>
    </>
  );
}
const Colors = ({ children }: { children: ReactNode }) => <WorkspaceColorsContext.Provider value={{ 'agent-hive': '#112233', 'hive-site': '#445566' }}>{children}</WorkspaceColorsContext.Provider>;
const row = (name: string): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${name}`) });
const openItem = (): void => void fireEvent.click(screen.getByRole('button', { name: 'open-item' })); // the groups show beside an item, never beside the list

beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

test('the four sections with their counts: skills and specialists count the catalogue, mcp and protocol show none (#313)', async () => {
  stubFetch();
  render(<Sidebar />);
  await waitFor(() => expect(screen.getByRole('button', { name: /^skills/ })).toHaveTextContent('skills5'));
  expect(screen.getByRole('button', { name: /^especialistas/ })).toHaveTextContent('especialistas1');
  expect(screen.getByRole('button', { name: 'mcp' })).toHaveTextContent(/^mcp$/);
  expect(screen.getByRole('button', { name: 'protocolo' })).toHaveTextContent(/^protocolo$/);
});

test("the open section's items by origin: hive first, then each workspace with its colour square; each with its state's dot, and the version count (#313, #492)", async () => {
  stubFetch();
  render(<Colors><Sidebar /></Colors>);
  openItem();
  await screen.findByRole('button', { name: /^build/ });
  const groups = screen.getAllByRole('group');
  expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['hive', 'agent-hive', 'hive-site']);
  expect(groups[1]?.querySelector('span[style]')).toHaveStyle({ backgroundColor: '#112233' });
  expect(row('build')).toHaveTextContent(/^build2$/);
  const dot = (name: string): Element | null => row(name).querySelector('[data-state]');
  expect(dot('build')).toHaveClass('bg-review');
  expect(dot('plan')).toHaveClass('bg-waiting');
  expect(dot('deploy')).toHaveClass('bg-faint');
});

test('an original row has no dot, the legend draws the original\'s ring in faint, a workspace item\'s dot is faint, a based-on row shows the arrow icon with its title (#492)', async () => {
  stubFetch();
  render(<Sidebar />);
  openItem();
  await screen.findByRole('button', { name: /^build/ });
  expect(row('spec').querySelector('[data-state="original"]')).toBeNull();
  expect(screen.getByRole('list', { name: 'estados' }).querySelector('[data-state="original"]')).toHaveClass('border-faint');
  expect(row('deploy').querySelector('[data-state]')).toHaveClass('bg-faint');
  const origin = row('build').querySelector('[title]');
  expect(origin).toHaveAttribute('title', 'baseada em superpowers:executing-plans · obra/superpowers · MIT');
  expect(origin?.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
});

test('on the list screen the side shows the four sections only, as the handoff draws 11a: the list itself holds the items (#313)', async () => {
  stubFetch();
  render(<Sidebar />);
  await waitFor(() => expect(screen.getByRole('button', { name: /^skills/ })).toHaveTextContent('skills5'));
  expect(screen.queryAllByRole('group')).toEqual([]);
  openItem();
  expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['hive', 'agent-hive', 'hive-site']);
});

test('typing filters the items by name or description; Ctrl+F opens the side and focuses the search, only while the view is shown (#313)', async () => {
  const user = userEvent.setup();
  stubFetch();
  const activate = vi.fn();
  const { rerender } = render(<Sidebar activate={activate} />);
  fireEvent.click(screen.getByRole('button', { name: 'open-update' })); // a screen with the items beside it and no editor
  await screen.findByRole('button', { name: /^build/ });
  expect(screen.getByText('Ctrl+F')).toBeInTheDocument();
  await user.type(screen.getByRole('searchbox', { name: 'buscar' }), 'preview');
  expect(screen.queryByRole('button', { name: /^build/ })).not.toBeInTheDocument();
  expect(row('deploy')).toBeInTheDocument();
  screen.getByRole('searchbox', { name: 'buscar' }).blur();
  fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });
  expect(activate).toHaveBeenCalledWith('plugins');
  expect(screen.getByRole('searchbox', { name: 'buscar' })).toHaveFocus();
  rerender(<Sidebar activate={activate} isShown={false} />);
  screen.getByRole('searchbox', { name: 'buscar' }).blur();
  fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });
  expect(activate).toHaveBeenCalledTimes(1);
});

test('with an item open Ctrl+F is its find\'s: the sidebar neither opens nor focuses its search, and the field shows no key (#1233)', async () => {
  stubFetch();
  const activate = vi.fn();
  render(<Sidebar activate={activate} />);
  openItem();
  await screen.findByRole('button', { name: /^build/ });
  fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });
  expect(activate).not.toHaveBeenCalled();
  expect(screen.getByRole('searchbox', { name: 'buscar' })).not.toHaveFocus();
  expect(screen.queryByText('Ctrl+F')).not.toBeInTheDocument();
});

test('Ctrl+F is left to Settings while its page is open over the view (#313, #689)', async () => {
  stubFetch();
  const activate = vi.fn();
  render(<Sidebar activate={activate} />);
  const page = document.body.appendChild(document.createElement('div'));
  page.setAttribute('data-settings-page', '');
  fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });
  expect(activate).not.toHaveBeenCalled();
  page.remove();
});

test('a section opens its screen and an item its own, marked; the legend lists the four states (#313)', async () => {
  const user = userEvent.setup();
  stubFetch();
  render(<Sidebar />);
  openItem(); // items show only beside an open item, so another one is picked from there
  await user.click(await screen.findByRole('button', { name: /^plan/ }));
  expect(screen.getByTestId('screen')).toHaveTextContent('{"kind":"item","id":"hive:plan"}');
  expect(row('plan')).toHaveAttribute('aria-current', 'true');
  await user.click(screen.getByRole('button', { name: /^especialistas/ }));
  expect(screen.getByTestId('screen')).toHaveTextContent('{"kind":"list","section":"specialists"}');
  await user.click(screen.getByRole('button', { name: 'mcp' }));
  expect(screen.getByTestId('screen')).toHaveTextContent('{"kind":"mcp"}');
  expect(within(screen.getByRole('list', { name: 'estados' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['original da hive', 'customizada', 'atualização disponível', 'do workspace']);
});

test("a failed read says so in the sidebar, in the user's language, never in the server's words (#313)", async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'EACCES' }, 500)));
  render(<Sidebar />);
  expect(await screen.findByRole('alert')).toHaveTextContent('não foi possível ler os plugins; veja o hive.log');
  expect(screen.queryByText(/EACCES/)).not.toBeInTheDocument();
});

test("an item's update screen selects that item's row and its section, and shows the section's groups, as the item screen does (#325)", async () => {
  stubFetch();
  render(<Sidebar />);
  await waitFor(() => expect(screen.getByRole('button', { name: /^skills/ })).toHaveTextContent('skills5'));
  fireEvent.click(screen.getByRole('button', { name: 'open-update' }));
  expect(row('plan')).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('button', { name: /^skills/ })).toHaveAttribute('aria-current', 'true');
  expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['hive', 'agent-hive', 'hive-site']);
});

test("a user-created item sits in a group of its own after hive, headed criadas por você with the hive group's dot; its dot keeps customized's look, titled criada por você (#983)", async () => {
  stubFetch(undefined, () => [...CATALOGUE, OWN]);
  render(<Sidebar />);
  openItem();
  await screen.findByRole('button', { name: /^release-check/ });
  const groups = screen.getAllByRole('group');
  expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['hive', 'criadas por você', 'agent-hive', 'hive-site']);
  expect(groups[1]?.firstElementChild).toHaveTextContent(/^criadas por você$/);
  expect(groups[1]?.firstElementChild?.querySelector('.bg-foreground')).toBeInTheDocument();
  const dot = row('release-check').querySelector('[data-state]');
  expect(dot).toHaveClass('bg-review');
  expect(dot).toHaveAttribute('title', 'criada por você');
});

test('the own group and its dot read created by you in English (#983)', async () => {
  setLanguage('en');
  stubFetch(undefined, () => [...CATALOGUE, OWN]);
  render(<Sidebar />);
  openItem();
  await screen.findByRole('button', { name: /^release-check/ });
  expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['hive', 'created by you', 'agent-hive', 'hive-site']);
  expect(row('release-check').querySelector('[data-state]')).toHaveAttribute('title', 'created by you');
});
