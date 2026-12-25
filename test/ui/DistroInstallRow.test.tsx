import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DistroRows } from '@/components/settings/DistroInstallRow';
import type { MachineBlock } from '@/components/settings/machine-rows';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';
import type { MachineLack } from '../../src/types';
import { type Answers, lack, serve } from './machines-fixtures';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
// The real one opens an xterm over a socket; its own tests cover it. A press on the stand-in ends the pty
vi.mock('@/components/PtyTab', () => ({
  PtyTab: ({ tab, label, onExit }: { tab: { ptyId: string }; label: string; onExit(ptyId: string): void }) =>
    <button type="button" aria-label={label} onClick={() => onExit(tab.ptyId)}>{tab.ptyId}</button>,
}));
beforeEach(() => { setLanguage('en'); vi.mocked(toast.error).mockClear(); reload.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const PATH = '/machines/wsl%3AUbuntu-24.04/installs';
const COMMANDS = { body: { installs: [{ tool: 'codex', url: 'u', command: 'install codex' }, { tool: 'glab', url: 'u', command: 'install glab' }, { tool: 'node', url: 'u' }] } };
const reload = vi.fn(async () => undefined);
const blockOf = (lacks: MachineLack[]): MachineBlock => ({ id: 'wsl:Ubuntu-24.04', workspaces: ['agent-hive'], isDefault: true, versions: [], lacks });
const rows = (lacks: MachineLack[], isChecking = false) => <DistroRows block={blockOf(lacks)} isChecking={isChecking} fontFamily="monospace" reload={reload} />;
const BOTH = [lack('codex'), lack('glab')];
const rowOf = (name: string) => within(screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name))!);
const terminal = () => screen.queryByRole('button', { name: 'install terminal in Ubuntu-24.04' });

async function openTerminal(answers: Answers, tool = 'codex') {
  const user = userEvent.setup();
  const served = serve({ [`GET ${PATH}`]: COMMANDS, [`POST ${PATH}/${tool}`]: { body: { ptyId: 'pty-1' } }, ...answers });
  const view = render(rows(BOTH));
  await user.click(await rowOf(tool).findByRole('button', { name: 'how to install' }));
  await user.click(rowOf(tool).getByRole('button', { name: 'run in Ubuntu-24.04' }));
  return { user, ...served, ...view };
}

test('how to install shows the route\'s command, copies it, and run in puts the terminal in its place', async () => {
  const { user, asked } = await openTerminal({});
  await waitFor(() => expect(terminal()).toHaveTextContent('pty-1'));
  expect(asked).toEqual([`GET ${PATH}`, `POST ${PATH}/codex`]);
  expect(screen.queryByText('install codex')).not.toBeInTheDocument();
  await user.click(rowOf('glab').getByRole('button', { name: 'how to install' }));
  expect(rowOf('glab').getByText('install glab')).toBeInTheDocument();
  expect(rowOf('glab').getByRole('button', { name: 'run in Ubuntu-24.04' })).toBeDisabled(); // one terminal per distro
  await user.click(rowOf('glab').getByRole('button', { name: 'copy the command' }));
  expect(await navigator.clipboard.readText()).toBe('install glab');
});

test('how to install says whether it is open', async () => {
  serve({ [`GET ${PATH}`]: COMMANDS });
  render(rows(BOTH));
  const how = await rowOf('codex').findByRole('button', { name: 'how to install' });
  expect(how).toHaveAttribute('aria-expanded', 'false');
  await userEvent.setup().click(how);
  expect(how).toHaveAttribute('aria-expanded', 'true');
});

test('a tool with no command, and commands that could not be read, leave only the page', async () => {
  serve({ [`GET ${PATH}`]: COMMANDS });
  const { unmount } = render(rows([lack('node', 'blocking')]));
  expect(await screen.findByRole('link', { name: 'install page' })).toHaveAttribute('href', 'https://example.com/node');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  unmount();
  serve({ [`GET ${PATH}`]: { status: 500, body: { error: 'x' } } });
  render(rows([lack('codex')]));
  expect(await screen.findByRole('link', { name: 'install page' })).toHaveAttribute('href', 'https://example.com/codex');
});

test('a login has its words and no action, and asks for no command; no lack draws nothing', () => {
  const { asked } = serve({});
  const { rerender, container } = render(rows([lack('claude', 'blocking', 'login'), lack('gh', 'optional', 'login')]));
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'claudenot logged in: run claude inside Ubuntu-24.04 and log in', 'ghoptional · not logged in: run gh auth login inside Ubuntu-24.04',
  ]);
  expect(screen.getAllByTestId('machine-alert')).toHaveLength(1);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  rerender(rows([]));
  expect(container).toBeEmptyDOMElement();
  expect(asked).toEqual([]);
});

test('the commands are read again after a check', async () => {
  const { asked } = serve({ [`GET ${PATH}`]: COMMANDS });
  const { rerender } = render(rows(BOTH));
  await waitFor(() => expect(asked).toHaveLength(1));
  rerender(rows(BOTH, true));
  rerender(rows(BOTH, false));
  await waitFor(() => expect(asked).toHaveLength(2));
});

test('closing a live terminal ends it; the command comes back', async () => {
  const { user, asked } = await openTerminal({});
  await user.click(await screen.findByRole('button', { name: 'close the terminal' }));
  await waitFor(() => expect(terminal()).not.toBeInTheDocument());
  expect(asked.at(-1)).toBe(`DELETE ${PATH}`);
  expect(screen.getByText('install codex')).toBeInTheDocument();
});

test.each([[404, false], [500, true]])('a close answered %i leaves the terminal shown: %s', async (status, isShown) => {
  const { user, asked } = await openTerminal({ [`DELETE ${PATH}`]: { status, body: { error: 'no' } } });
  await user.click(await screen.findByRole('button', { name: 'close the terminal' }));
  await waitFor(() => expect(asked).toContain(`DELETE ${PATH}`));
  await waitFor(() => expect(terminal() !== null).toBe(isShown));
  await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toHaveLength(isShown ? 1 : 0));
  expect(terminal() !== null).toBe(isShown);
});

test('an unmount ends nothing', async () => {
  const { asked, unmount } = await openTerminal({});
  await waitFor(() => expect(terminal()).toBeInTheDocument());
  unmount();
  expect(asked.some((route) => route.startsWith('DELETE'))).toBe(false);
});

test('after an exit with the lack still there the output stays, run again posts, and close deletes nothing', async () => {
  const { user, asked } = await openTerminal({});
  await waitFor(() => expect(terminal()).toBeInTheDocument());
  await user.click(terminal()!); // the pty exits
  expect(terminal()).toBeInTheDocument();
  await user.click(rowOf('codex').getByRole('button', { name: 'run again' }));
  expect(asked.filter((route) => route === `POST ${PATH}/codex`)).toHaveLength(2);
  await user.click(terminal()!);
  await user.click(screen.getByRole('button', { name: 'close the terminal' }));
  expect(terminal()).not.toBeInTheDocument();
  expect(asked.some((route) => route.startsWith('DELETE'))).toBe(false);
});

test('a live terminal keeps its row when the lack goes, and the row goes after the exit', async () => {
  const { user, rerender } = await openTerminal({});
  await waitFor(() => expect(terminal()).toBeInTheDocument());
  const shown = terminal();
  rerender(rows([lack('glab')]));
  expect(terminal()).toBe(shown); // the same element: the xterm was not mounted again
  await user.click(shown!);
  expect(terminal()).not.toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

test('a distro busy with another tool shows that tool\'s terminal, in a row of its own when it is no lack', async () => {
  const busy = { status: 409, body: { error: 'busy', code: 'install_busy', tool: 'git' } };
  await openTerminal({ [`POST ${PATH}/codex`]: busy, [`POST ${PATH}/git`]: { body: { ptyId: 'pty-git' } } });
  await waitFor(() => expect(terminal()).toHaveTextContent('pty-git'));
  expect(rowOf('git').getByRole('button', { name: 'install terminal in Ubuntu-24.04' })).toBeInTheDocument();
  expect(toast.error).not.toHaveBeenCalled();
});

test('a distro that stopped says so in a toast and is read again', async () => {
  await openTerminal({ [`POST ${PATH}/codex`]: { status: 409, body: { error: 'Ubuntu-24.04 is stopped', code: 'machine_unavailable', reason: 'stopped' } } });
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Ubuntu-24.04 is stopped'));
  expect(reload).toHaveBeenCalledTimes(1);
  expect(terminal()).not.toBeInTheDocument();
});
