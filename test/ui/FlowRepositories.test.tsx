import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FlowRepositories } from '@/components/FlowRepositories';
import { repoPath, resetRepositories } from '@/hooks/use-repositories';
import { setLanguage } from '@/i18n';
import { emitReadModelEvent } from '@/lib/review-events';
import { readView, resetViewState } from '@/lib/view-state';
import type { RepoSummary } from '../../src/types';

const repo = (name: string, day: number): RepoSummary => ({
  host: 'github.com', repository: `acme/${name}`, url: `https://github.com/acme/${name}`, workspace: 'hive', openPrs: day, openIssues: 0, closedIssues: 0, canPush: true, issuesEnabled: true, syncedAt: '2026-10-05T09:00:00Z', lastActivity: `2026-10-0${day}T09:00:00Z`,
});
// newest first by last activity: g f e d c b a
const LIST = [repo('a', 1), repo('b', 2), repo('c', 3), repo('d', 4), repo('e', 5), repo('f', 6), repo('g', 7)];
let listed: RepoSummary[] = LIST;
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(listed), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => {
  setLanguage('pt');
  listed = LIST;
  resetRepositories();
  resetViewState();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

// The rows in their order, by their title: the full owner/name
const rowNames = (): string[] => screen.queryAllByRole('button').filter((b) => b.hasAttribute('aria-pressed')).map((b) => b.title);
// The mark a child row hangs under (handoff §4d): fork ⑂ (git-fork), nested ↳ (corner-down-right); none on an ordinary row
const mark = (title: string): string | null => screen.getByTitle(title).querySelector('[data-child]')?.getAttribute('data-child') ?? null;

test('pinned first in pin order, then the five most recent, the rest behind +N, which expands the list (#757)', async () => {
  const user = userEvent.setup();
  resetViewState({ repositories: { pinned: ['github.com/acme/b'] } });
  render(<FlowRepositories onPick={vi.fn()} />);
  expect(await screen.findByText('fixados')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith('/repositories');
  expect(screen.getByText('recentes')).toBeInTheDocument();
  expect(rowNames()).toEqual(['acme/b', 'acme/g', 'acme/f', 'acme/e', 'acme/d', 'acme/c']);
  expect(within(screen.getByTitle('acme/g')).getByText('7')).toHaveClass('tabular-nums'); // its open PRs
  await user.click(screen.getByRole('button', { name: '+1 repositórios' }));
  expect(rowNames()).toEqual(['acme/b', 'acme/g', 'acme/f', 'acme/e', 'acme/d', 'acme/c', 'acme/a']);
});

test('pin and unpin in the ⋯ move a row and save the pins; abrir no github opens the repository (#757)', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  vi.stubGlobal('open', open);
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('acme/g');
  const menu = async (name: string, item: string): Promise<void> => {
    screen.getByRole('button', { name: `ações de ${name}` }).focus(); // Radix's menu opens on a key under jsdom, not on a click
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('menuitem', { name: item }));
  };
  await menu('acme/c', 'fixar');
  expect(rowNames()[0]).toBe('acme/c');
  expect(readView('repositories')).toEqual({ pinned: ['github.com/acme/c'] });
  await menu('acme/c', 'desafixar');
  expect(readView('repositories')).toEqual({ pinned: [] });
  expect(screen.queryByText('fixados')).not.toBeInTheDocument();
  await menu('acme/g', 'abrir no github');
  expect(open).toHaveBeenCalledWith('https://github.com/acme/g', '_blank', 'noreferrer');
});

test('a GitLab repository\'s ⋯ opens it on GitLab (#1062)', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  vi.stubGlobal('open', open);
  listed = [{ ...repo('g', 7), host: 'gitlab.com', url: 'https://gitlab.com/acme/g' }];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('acme/g');
  screen.getByRole('button', { name: 'ações de acme/g' }).focus(); // Radix's menu opens on a key under jsdom, not on a click
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('menuitem', { name: 'abrir no gitlab' }));
  expect(open).toHaveBeenCalledWith('https://gitlab.com/acme/g', '_blank', 'noreferrer');
});

test('a row\'s click picks its repository and the picked row is pressed; with nothing listed no row shows (#757, #572)', async () => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  const { unmount } = render(<FlowRepositories selected="github.com/acme/c" onPick={onPick} />);
  await screen.findByTitle('acme/g');
  expect(screen.getByTitle('acme/c')).toHaveAttribute('aria-pressed', 'true');
  await user.click(within(screen.getByTitle('acme/g')).getByText('g'));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ host: 'github.com', repository: 'acme/g' }));
  unmount();
  listed = [];
  render(<FlowRepositories onPick={onPick} />);
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  // the module's list still holds the last read until the empty answer lands
  await vi.waitFor(() => expect(rowNames()).toEqual([]));
});

test('a fork workspace\'s original and fork stay together, the original first, named in full, the fork under ⑂; the pair sorts by its newest activity and a pin on one pins both (#854)', async () => {
  const user = userEvent.setup();
  listed = [
    repo('a', 1), { ...repo('b', 9), repository: 'ex/excalidraw', role: 'original', pr: 'original', pair: 'github.com/me/excalidraw', workspace: 'excalidraw' },
    repo('c', 5), { ...repo('d', 2), repository: 'me/excalidraw', role: 'fork', pr: 'original', pair: 'github.com/ex/excalidraw', workspace: 'excalidraw' },
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('ex/excalidraw');
  expect(rowNames()).toEqual(['ex/excalidraw', 'me/excalidraw', 'acme/c', 'acme/a']);
  expect(within(screen.getByTitle('ex/excalidraw')).getByText(/^excalidraw · original/)).toBeInTheDocument();
  expect(mark('me/excalidraw')).toBe('fork');
  expect(mark('ex/excalidraw')).toBeNull();
  expect(screen.getByTitle('me/excalidraw')).toHaveClass('-mt-1.5'); // 6px nearer its parent
  expect(within(screen.getByTitle('me/excalidraw')).getByText(/^fork/)).toHaveClass('pl-[34px]');
  screen.getByRole('button', { name: 'ações de me/excalidraw' }).focus();
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('menuitem', { name: 'fixar' }));
  expect(screen.getByText('fixados')).toBeInTheDocument();
  expect(rowNames()).toEqual(['ex/excalidraw', 'me/excalidraw', 'acme/c', 'acme/a']);
});

test('a fork pairs with the repository its pair names, not the one GitHub calls its parent: the upstream remote\'s old name still finds it (#886)', async () => {
  listed = [
    { ...repo('b', 9), repository: 'up/old-name', role: 'original', pr: 'original', pair: 'github.com/me/new-name', workspace: 'meet' },
    repo('c', 5),
    { ...repo('d', 2), repository: 'me/new-name', role: 'fork', pr: 'original', pair: 'github.com/up/old-name', fork: { parent: 'up/new-name' }, workspace: 'meet' },
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('up/old-name');
  expect(rowNames()).toEqual(['up/old-name', 'me/new-name', 'acme/c']);
  expect(mark('me/new-name')).toBe('fork');
});

test('an original listed first by another workspace, with no role, still has its fork right after it (#886)', async () => {
  listed = [
    { ...repo('b', 9), repository: 'up/x', workspace: 'other' },
    repo('c', 5),
    { ...repo('d', 2), repository: 'me/x', role: 'fork', pr: 'original', pair: 'github.com/up/x', workspace: 'x' },
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('up/x');
  expect(rowNames()).toEqual(['up/x', 'me/x', 'acme/c']);
  expect(mark('me/x')).toBe('fork');
});

test('a fork whose original is not listed is an ordinary row: no mark, no fork label, its workspace and short name, sorted by its own activity (#886)', async () => {
  listed = [
    repo('a', 1), repo('c', 5),
    { ...repo('d', 2), repository: 'me/lone', role: 'fork', pr: 'original', pair: 'github.com/up/gone', fork: { parent: 'up/gone' }, workspace: 'lone' },
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('me/lone');
  expect(rowNames()).toEqual(['acme/c', 'me/lone', 'acme/a']);
  const row = within(screen.getByTitle('me/lone'));
  expect(mark('me/lone')).toBeNull();
  expect(row.queryByText(/^fork/)).not.toBeInTheDocument();
  expect(row.getByText('lone')).toBeInTheDocument(); // the short name, as any row without a role
  expect(row.getByText(/^lone · /)).toHaveClass('pl-4'); // its workspace on the second line, not the fork's indent
});

test('a fork whose original is another pair\'s fork still shows: each row is placed once (#886)', async () => {
  listed = [
    { ...repo('p', 9), repository: 'up/p', role: 'original', pr: 'original', pair: 'github.com/me/b', workspace: 'ws2' },
    { ...repo('b', 8), repository: 'me/b', role: 'fork', pr: 'original', pair: 'github.com/up/p', workspace: 'ws2' },
    { ...repo('c', 7), repository: 'me/c', role: 'fork', pr: 'original', pair: 'github.com/me/b', workspace: 'ws3' },
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('up/p');
  expect(rowNames()).toEqual(['up/p', 'me/b', 'me/c']);
});

test('any readModel event reads the repositories again, whatever its repository or kinds (#182)', async () => {
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('acme/g');
  listed = [...LIST, repo('h', 8)];
  act(() => emitReadModelEvent({ repository: 'acme/elsewhere', kinds: ['labels'] }));
  expect(await screen.findByTitle('acme/h')).toBeInTheDocument();
});

test('a row whose repository the model never synced shows sincronizando… in place of its open PRs (#182)', async () => {
  listed = [{ ...repo('a', 1), syncedAt: null }, repo('b', 2)];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('acme/a');
  expect(within(screen.getByTitle('acme/a')).getByRole('status', { name: 'sincronizando…' })).toHaveClass('text-muted-foreground');
  expect(within(screen.getByTitle('acme/a')).queryByText('1')).not.toBeInTheDocument();
  expect(within(screen.getByTitle('acme/b')).queryByRole('status')).not.toBeInTheDocument();
  expect(within(screen.getByTitle('acme/b')).getByText('2')).toHaveClass('tabular-nums');
});

test('a read overtaken by a newer one is dropped, so a burst of events never lands an older list (#182)', async () => {
  let release: (() => void) | undefined;
  fetchMock.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { release = resolve; });
    return new Response(JSON.stringify([repo('old', 1)]), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  render(<FlowRepositories onPick={vi.fn()} />); // the mount's read waits
  listed = [repo('new', 2)];
  await act(async () => emitReadModelEvent({ repository: 'acme/new', kinds: ['issues'] }));
  expect(await screen.findByTitle('acme/new')).toBeInTheDocument();
  await act(async () => release?.());
  expect(screen.queryByTitle('acme/old')).not.toBeInTheDocument();
  expect(screen.getByTitle('acme/new')).toBeInTheDocument();
});

test('a nested repo hangs under its workspace\'s repository, after its fork, with ↳ and repo aninhado; a pin on it pins the whole unit; one whose pair is not listed is an ordinary row (#653)', async () => {
  const user = userEvent.setup();
  listed = [
    { ...repo('b', 9), repository: 'ex/excalidraw', role: 'original', pr: 'original', pair: 'github.com/me/excalidraw', workspace: 'excalidraw' },
    repo('c', 5),
    { ...repo('d', 2), repository: 'me/excalidraw', role: 'fork', pr: 'original', pair: 'github.com/ex/excalidraw', workspace: 'excalidraw' },
    { ...repo('e', 1), repository: 'acme/docs', role: 'nested', pair: 'github.com/ex/excalidraw', workspace: 'excalidraw' },
    { ...repo('f', 3), repository: 'acme/lone', role: 'nested', pair: 'github.com/acme/gone' },
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('acme/docs');
  expect(rowNames()).toEqual(['ex/excalidraw', 'me/excalidraw', 'acme/docs', 'acme/c', 'acme/lone']);
  expect(mark('acme/docs')).toBe('nested');
  expect(within(screen.getByTitle('acme/docs')).getByText(/^repo aninhado/)).toHaveClass('pl-[34px]');
  expect(mark('acme/lone')).toBeNull();
  screen.getByRole('button', { name: 'ações de acme/docs' }).focus();
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('menuitem', { name: 'fixar' }));
  expect(screen.getByText('fixados')).toBeInTheDocument();
  expect(rowNames()).toEqual(['ex/excalidraw', 'me/excalidraw', 'acme/docs', 'acme/c', 'acme/lone']);
});

test('the recent cut never splits a unit: a fork and a nested repo past the fifth row still show with their repository (#653)', async () => {
  listed = [
    repo('a', 9), repo('b', 8), repo('c', 7), repo('d', 6),
    { ...repo('e', 5), role: 'original', pair: 'github.com/me/e' }, { ...repo('f', 4), repository: 'me/e', role: 'fork', pair: 'github.com/acme/e' },
    { ...repo('g', 3), repository: 'acme/e-docs', role: 'nested', pair: 'github.com/acme/e' }, repo('h', 2),
  ];
  render(<FlowRepositories onPick={vi.fn()} />);
  await screen.findByTitle('acme/a');
  expect(rowNames()).toEqual(['acme/a', 'acme/b', 'acme/c', 'acme/d', 'acme/e', 'me/e', 'acme/e-docs']);
  expect(screen.getByRole('button', { name: '+1 repositórios' })).toBeInTheDocument();
});

test('repoPath is the host, then the path in one encoded segment (#1045, decision 12)', () => {
  expect(repoPath('github.com', 'acme/site')).toBe('/repositories/github.com/acme%2Fsite');
  expect(repoPath('git.example.com', 'acme/platform/site')).toBe('/repositories/git.example.com/acme%2Fplatform%2Fsite');
});

test('one path on two hosts is two rows, each picked and pinned on its own; a pin stored as a bare path pins nothing (#1045, decisions 2, 13)', async () => {
  const user = userEvent.setup();
  resetViewState({ repositories: { pinned: ['acme/a'] } });
  listed = [repo('a', 1), { ...repo('a', 2), host: 'gitlab.com', url: 'https://gitlab.com/acme/a', workspace: 'lab' }];
  const onPick = vi.fn();
  render(<FlowRepositories selected="gitlab.com/acme/a" onPick={onPick} />);
  await vi.waitFor(() => expect(rowNames()).toEqual(['acme/a', 'acme/a']));
  expect(screen.queryByText('fixados')).not.toBeInTheDocument();
  const rows = screen.getAllByTitle('acme/a'); // newest first: the gitlab.com row, then the github.com one
  expect(rows.map((row) => row.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
  await user.click(within(rows[1]).getByText('a'));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ host: 'github.com', repository: 'acme/a' }));
  screen.getAllByRole('button', { name: 'ações de acme/a' })[0].focus(); // Radix's menu opens on a key under jsdom
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('menuitem', { name: 'fixar' }));
  // the bare pin is never converted nor cleaned up (decision 13): it stays stored, matching no row
  expect(readView('repositories')).toEqual({ pinned: ['acme/a', 'gitlab.com/acme/a'] });
});
