import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { clearAskedSession } from '@/lib/open-workspace';
import { refreshProposals, resetProposals } from '@/lib/proposals';
import { toast } from '@/lib/toast';
import { BAD, KEPT, OLD, READY, SETUP, shownOf, TEST, WIDE } from './proposal-kit';
import { box, onCancel, openPage, PAGE, renderPage } from './proposal-page-kit';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

// The items of the review page (#1411)
const card = (name: string): HTMLElement => screen.getByRole('region', { name });
const rowOf = (name: string): HTMLElement => {
  const row = box(name).closest('li');
  if (row === null) throw new Error(`${name} is in a list`);
  return row;
};
const NEXT = shownOf([TEST], { id: 'p2', at: '2027-01-01T11:00:00.000Z', session: { ...READY.session, agent: 'codex' } });

beforeEach(() => { setLanguage('en'); });
afterEach(() => { act(() => clearAskedSession()); resetProposals(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('an item sits in the card its reach says, and a card with no item does not show (#1411)', async () => {
  const { put } = await openPage(shownOf([SETUP, WIDE]));
  expect(within(card('only hive')).getAllByRole('checkbox')).toEqual([box('worktree setup')]);
  expect(within(card('other workspaces too')).getAllByRole('checkbox')).toEqual([box('memory')]);
  expect(screen.getByText('these apply to the whole Hive')).toBeInTheDocument();
  await put(shownOf([SETUP]));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'other workspaces too' })).not.toBeInTheDocument());
});

test('each item shows its lines, its reason and where that came from (#1411)', async () => {
  await openPage(shownOf([SETUP, TEST]));
  const marks = (name: string): (string | null)[] => [...rowOf(name).querySelectorAll('[data-mark]')].map((line) => line.textContent);
  expect(marks('worktree setup')).toEqual(['+new: RUN pnpm install']);
  expect(marks('testCommand')).toEqual(['−today: npm test', '+new: pnpm test']);
  expect(rowOf('worktree setup')).toHaveTextContent('why setup · you answered in the session');
  expect(within(rowOf('testCommand')).getByText('package.json')).toHaveClass('font-mono');
  expect(box('testCommand')).toHaveAccessibleDescription(/pnpm test/);
});

test('what needs a look starts unticked, and what cannot be applied is disabled with its reason (#1411)', async () => {
  await openPage(shownOf([SETUP, OLD, BAD, WIDE]));
  expect(box('worktree setup')).toBeChecked();
  expect(box('base branch')).not.toBeChecked();
  expect(rowOf('base branch')).toHaveTextContent('changed after the proposal: it was main, now it is next');
  expect(box('memory')).not.toBeChecked();
  expect(rowOf('memory')).toHaveTextContent('also changes api: the new limit applies to lint');
  expect(box('nested repo')).toBeDisabled();
  expect(rowOf('nested repo')).toHaveTextContent('cannot be applied: site is not a repository · ask for a fix in the session');
});

test('text that does not show is written out, and the item starts unticked and says so (#1411)', async () => {
  const reason = { text: 'see\u202E this', source: { file: 'a\u200B.md' } };
  await openPage(shownOf([{ ...TEST, value: 'pnpm test\u{E0041}', reason } as typeof TEST, { ...BAD, refusal: 'no \u2066site' }]));
  expect(box('testCommand')).not.toBeChecked();
  expect(rowOf('testCommand')).toHaveTextContent('pnpm test⟨U+E0041⟩');
  expect(rowOf('testCommand')).toHaveTextContent('see⟨U+202E⟩ this · a⟨U+200B⟩.md');
  expect(rowOf('testCommand')).toHaveTextContent('has characters that do not show · each is written here as ⟨U+…⟩');
  expect(rowOf('nested repo')).toHaveTextContent('cannot be applied: no ⟨U+2066⟩site');
});

test('an applied item shows its new value with no mark and no checkbox (#1411)', async () => {
  await openPage(shownOf([{ ...TEST, applied: true }, SETUP]));
  expect(screen.queryByRole('checkbox', { name: 'testCommand' })).not.toBeInTheDocument();
  const row = screen.getByText('testCommand').closest('li');
  expect(row).toHaveTextContent('pnpm test');
  expect(row).toHaveTextContent('applied');
  expect(row?.querySelectorAll('[data-mark=" "]')).toHaveLength(1);
});

test('asking for a fix opens the session and sends nothing (#1411)', async () => {
  const user = userEvent.setup();
  const { asked } = await openPage(shownOf([BAD]));
  await user.click(screen.getByRole('button', { name: 'ask for a fix in the session' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(screen.getByText(KEPT.id)).toBeInTheDocument();
  expect(asked.filter((route) => route.startsWith('POST'))).toEqual([]);
});

test('a tick survives a new read, and lapses once the value of today changed (#1411)', async () => {
  const user = userEvent.setup();
  const { put } = await openPage(shownOf([TEST]));
  await user.click(box('testCommand'));
  expect(box('testCommand')).not.toBeChecked();
  await put(shownOf([TEST, SETUP]));
  await screen.findByRole('checkbox', { name: 'worktree setup' });
  expect(box('testCommand')).not.toBeChecked();
  await put(shownOf([{ ...TEST, today: 'yarn test' } as typeof TEST]));
  await waitFor(() => expect(box('testCommand')).toBeChecked());
});

test('another proposal disables the old items under the old header, until the new one is asked for (#1411)', async () => {
  const user = userEvent.setup();
  const { put } = await openPage(shownOf([SETUP]));
  await put(NEXT);
  expect(await screen.findByText(/^the session saved another proposal, .* ago$/)).toBeInTheDocument();
  expect(box('worktree setup')).toBeDisabled();
  expect(screen.getByText(/^claude 750fe5b0 · /)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'see the new one' }));
  expect(await screen.findByRole('checkbox', { name: 'testCommand' })).toBeChecked();
  expect(screen.queryByRole('checkbox', { name: 'worktree setup' })).not.toBeInTheDocument();
  expect(screen.getByText(/^codex 750fe5b0 · /)).toBeInTheDocument();
  expect(screen.queryByText(/saved another proposal/)).not.toBeInTheDocument();
});

test('a first read that fails says so and tries again; a later one keeps what is shown (#1411)', async () => {
  const user = userEvent.setup();
  const failed = { 'GET /workspaces/hive/proposal': { status: 500, body: { error: 'boom' } } };
  const shown = shownOf([SETUP]);
  const { answers, asked } = await renderPage(shown, failed);
  expect(await screen.findByText('the proposal could not be read')).toBeInTheDocument();
  Object.assign(answers, { 'GET /workspaces/hive/proposal': { body: { proposal: shown } } });
  await user.click(screen.getByRole('button', { name: 'try again' }));
  expect(await screen.findByRole('checkbox', { name: 'worktree setup' })).toBeChecked();
  const reads = (): number => asked.filter((route) => route === 'GET /workspaces/hive/proposal').length;
  const before = reads();
  Object.assign(answers, failed);
  await act(() => refreshProposals());
  await waitFor(() => expect(reads()).toBe(before + 1));
  await act(async () => undefined);
  expect(screen.queryByText('the proposal could not be read')).not.toBeInTheDocument();
  expect(box('worktree setup')).toBeChecked();
});

test('a proposal closed elsewhere lands on the workspace\'s card with no toast (#1411)', async () => {
  const { put } = await openPage(shownOf([SETUP]));
  await put();
  await waitFor(() => expect(screen.getByRole('region', { name: 'hive' })).toHaveClass('setting-highlight'));
  expect(toast.success).not.toHaveBeenCalled();
});

test('leaving the page drops its ticks (#1411)', async () => {
  const user = userEvent.setup();
  const { show } = await openPage(shownOf([SETUP]));
  await user.click(box('worktree setup'));
  await user.click(screen.getByRole('button', { name: 'hive' }));
  expect(screen.queryByRole('checkbox', { name: 'worktree setup' })).not.toBeInTheDocument();
  show(PAGE);
  expect(await screen.findByRole('checkbox', { name: 'worktree setup' })).toBeChecked();
});
