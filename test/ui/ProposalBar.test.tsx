import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProposalBar } from '@/components/settings/ProposalBar';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { resetProposals } from '@/lib/proposals';
import { toast } from '@/lib/toast';
import type { ShownItem } from '../../src/types';
import { later } from './machines-fixtures';
import { BAD, OLD, reviewOf, SETUP, shownOf, TEST } from './proposal-kit';
import { answersFor, box, INFO, openPage, PAGE } from './proposal-page-kit';
import { infoWith, ws } from './settings-info-fixture';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

// The bar of the review page (#1411): apply, its refusals, and discard
const APPLY = 'POST /workspaces/hive/proposal/apply';
const DISCARD = 'POST /workspaces/hive/proposal/discard';
const OK = { body: { ok: true } };
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const applied = (item: ShownItem): ShownItem => ({ ...item, applied: true });
const refusal = (code: string, rest: object = {}) => ({ status: 409, body: { error: 'the server\'s words', code, ...rest } });
const count = (asked: readonly string[], route: string): number => asked.filter((each) => each === route).length;
const onCard = async (): Promise<void> => { await waitFor(() => expect(screen.getByRole('region', { name: 'hive' })).toHaveClass('setting-highlight')); };
const nameField = (): HTMLElement => screen.getByLabelText(`${t('settings.workspaces.name')} 2`);
const save = (): HTMLElement => button(t('settings.save'));

beforeEach(() => { setLanguage('en'); });
afterEach(() => { resetProposals(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('apply sends the ticked items once, and they read as applied with the new count (#1411)', async () => {
  const user = userEvent.setup();
  const sent = later();
  const { answers, asked, bodies } = await openPage(shownOf([SETUP, TEST, OLD, BAD]), { [APPLY]: sent.reply });
  await user.click(box('testCommand'));
  expect(screen.getByText('1 of 4 items ticked')).toBeInTheDocument();
  await user.click(button('apply 1 item'));
  expect(button('applying…')).toBeDisabled();
  expect(box('testCommand')).toBeDisabled();
  expect(button('discard')).toBeDisabled();
  fireEvent.click(button('applying…'));
  Object.assign(answers, answersFor(shownOf([applied(SETUP), TEST, OLD, BAD])));
  await act(async () => { sent.send(OK); });
  expect(await screen.findByText('1 applied · 0 of 3 items ticked')).toBeInTheDocument();
  await waitFor(() => expect(box('testCommand')).toBeEnabled());
  expect(screen.queryByRole('checkbox', { name: 'worktree setup' })).not.toBeInTheDocument();
  expect(button('apply')).toBeDisabled(); // nothing is ticked
  expect(count(asked, APPLY)).toBe(1);
  expect(bodies[asked.indexOf(APPLY)]).toEqual({ id: 'p1', items: ['setup'] });
  expect(toast.success).not.toHaveBeenCalled();
});

test('a refused item is named with a link to it, nothing reads as applied, and unticking it clears the error (#1411)', async () => {
  const user = userEvent.setup();
  const { asked } = await openPage(shownOf([SETUP, TEST]), { [APPLY]: refusal('item_refused', { item: 'setup' }) });
  await user.click(button('apply 2 items'));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('nothing was applied: worktree setup was refused · untick the item or ask for a fix in the session');
  expect(screen.getByText(/^refused: the server's words/)).toBeInTheDocument();
  await user.click(within(alert).getByRole('button', { name: 'worktree setup' }));
  expect(box('worktree setup')).toHaveFocus();
  expect(box('testCommand')).toBeChecked();
  await user.click(box('worktree setup'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText(/^refused:/)).not.toBeInTheDocument();
  expect(button('apply 1 item')).toBeEnabled();
  expect(asked).not.toContain('GET /settings');
});

test.each([
  ['workspace_refused', 'nothing was applied: the server\'s words', false],
  ['item_not_pending', 'nothing was applied: the proposal changed meanwhile', false],
  ['not_written', 'nothing was applied: the settings could not be saved · the detail is in hive.log', false],
  ['unknown_workspace', 'this workspace is no longer in the Hive', false],
  ['proposal_failed', 'the apply could not be confirmed · the detail is in hive.log', true],
])('%s shows its words and marks nothing as applied (#1411)', async (code, words, isRead) => {
  const user = userEvent.setup();
  const { asked } = await openPage(shownOf([SETUP]), { [APPLY]: refusal(code) });
  await user.click(button('apply 1 item'));
  expect(await screen.findByRole('alert')).toHaveTextContent(words);
  await waitFor(() => expect(box('worktree setup')).toBeEnabled());
  expect(box('worktree setup')).toBeChecked();
  expect(asked.includes('GET /settings')).toBe(isRead);
});

test('settings saved but not all in use say so in a toast, and are read again (#1411)', async () => {
  const user = userEvent.setup();
  const { asked } = await openPage(shownOf([SETUP]), { [APPLY]: refusal('not_activated') });
  await user.click(button('apply 1 item'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('the settings were saved, but the Hive could not start using all of them · the detail is in hive.log'));
  await waitFor(() => expect(asked).toContain('GET /settings'));
});

test('applying the last items lands on the card, and a toast counts them all (#1411)', async () => {
  const user = userEvent.setup();
  const { answers } = await openPage(shownOf([applied(TEST), SETUP]), { [APPLY]: OK });
  Object.assign(answers, answersFor());
  await user.click(button('apply 1 item'));
  await onCard();
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('proposal for hive: 2 items applied');
});

test('an answer that comes after the page was left is a toast when it failed, and nothing when it went through (#1411)', async () => {
  const user = userEvent.setup();
  const first = later();
  const { answers, show } = await openPage(shownOf([SETUP, TEST]), { [APPLY]: first.reply });
  await user.click(button('apply 2 items'));
  await user.click(button('hive'));
  await act(async () => { first.send(refusal('not_written')); });
  await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith('nothing was applied: the settings could not be saved · the detail is in hive.log'));
  show(PAGE);
  await user.click(await screen.findByRole('checkbox', { name: 'testCommand' }));
  const second = later();
  Object.assign(answers, { [APPLY]: second.reply });
  await user.click(button('apply 1 item'));
  await user.click(button('hive'));
  await act(async () => { second.send(OK); });
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();
});

test('the answer of an apply never lands on the proposal that took its place (#1411)', async () => {
  const user = userEvent.setup();
  const sent = later();
  const { put } = await openPage(shownOf([SETUP]), { [APPLY]: sent.reply });
  await user.click(button('apply 1 item'));
  await put(shownOf([{ ...TEST, id: 'setup' }], { id: 'p2', at: '2027-01-01T11:00:00.000Z' })); // ids count from one in every proposal
  await user.click(await screen.findByRole('button', { name: 'see the new one' }));
  await act(async () => { sent.send(refusal('item_refused', { item: 'setup' })); });
  await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith('nothing was applied: worktree setup was refused · untick the item or ask for a fix in the session'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(button('apply 1 item')).toBeEnabled();
});

test('Settings closed and opened again during an apply still waits for it, then takes what it wrote (#1411)', async () => {
  const user = userEvent.setup();
  const sent = later();
  const read = later();
  const { asked, unmount } = await openPage(shownOf([SETUP, OLD]), { [APPLY]: sent.reply, 'GET /settings': read.reply });
  await user.click(button('apply 1 item'));
  unmount();
  render(<Settings info={INFO} onSaved={vi.fn()} />);
  await user.type(nameField(), '2');
  expect(save()).toBeDisabled();
  await act(async () => { sent.send(OK); });
  await waitFor(() => expect(asked).toContain('GET /settings'));
  expect(save()).toBeDisabled();
  await act(async () => { read.send({ body: INFO }); });
  await waitFor(() => expect(save()).toBeEnabled());
});

test('a save after an apply waits for the applied values and sends them (#1411)', async () => {
  const user = userEvent.setup();
  const read = later();
  const { answers, asked, bodies } = await openPage(shownOf([SETUP, OLD]), { [APPLY]: OK, 'GET /settings': read.reply, 'POST /settings': OK });
  Object.assign(answers, answersFor(shownOf([applied(SETUP), OLD])));
  await user.click(button('apply 1 item'));
  await waitFor(() => expect(asked).toContain('GET /settings'));
  await user.click(button('hive'));
  await user.type(nameField(), '2');
  expect(save()).toBeDisabled();
  await act(async () => { read.send({ body: infoWith([Object.assign(ws('hive', 'local'), { setup: 'RUN pnpm install' }), ws('api', 'local')]) }); });
  await waitFor(() => expect(save()).toBeEnabled());
  await user.click(save());
  await waitFor(() => expect(asked).toContain('POST /settings'));
  const body = bodies[asked.indexOf('POST /settings')] as { workspaces: unknown[] };
  expect(body.workspaces).toMatchObject([{ name: 'hive', setup: 'RUN pnpm install' }, { name: 'api2' }]);
});

test('a change in the form puts its save bar in the bar\'s place, and cancelling it brings the bar back (#1411)', async () => {
  const user = userEvent.setup();
  const { show } = await openPage(shownOf([SETUP]));
  await user.click(button('hive'));
  await user.type(nameField(), '2');
  expect(screen.queryByText(/before applying the proposal/)).not.toBeInTheDocument(); // the page is not on screen
  show(PAGE);
  expect(await screen.findByText('1 unsaved change in workspaces · save or cancel before applying the proposal')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^apply/ })).not.toBeInTheDocument();
  await user.click(button(t('settings.cancel')));
  await user.click(await screen.findByRole('button', { name: t('settings.discard.confirm') }));
  expect(await screen.findByRole('button', { name: 'apply 1 item' })).toBeEnabled();
  expect(INFO.config?.comb.workspaces).toHaveLength(2);
});

test('another proposal locks the bar (#1411)', async () => {
  const { put } = await openPage(shownOf([SETUP]));
  await put(shownOf([TEST], { id: 'p2', at: '2027-01-01T11:00:00.000Z' }));
  await waitFor(() => expect(button('apply 1 item')).toBeDisabled());
  expect(button('discard')).toBeDisabled();
});

test('unsaved text of a ticked variable blocks the apply, and unticking it releases it (#1411)', () => {
  const review = reviewOf({ isShown: true, shown: shownOf([TEST, SETUP]), ticked: new Set(['test', 'setup']) });
  const isUnsaved = (name: string): boolean => name === 'testCommand';
  const { rerender } = render(<ProposalBar review={review} isUnsaved={isUnsaved} />);
  expect(screen.getByText('testCommand has unsaved text in variables · save or cancel it before applying')).toBeInTheDocument();
  expect(button('apply 2 items')).toBeDisabled();
  rerender(<ProposalBar review={{ ...review, ticked: new Set(['setup']) }} isUnsaved={isUnsaved} />);
  expect(screen.getByText('1 of 2 items ticked')).toBeInTheDocument();
  expect(button('apply 1 item')).toBeEnabled();
});

test('discarding asks first, then lands on the card with its quiet row (#1411)', async () => {
  const user = userEvent.setup();
  const { answers, asked, bodies } = await openPage(shownOf([applied(TEST), SETUP]), { [DISCARD]: OK });
  await user.click(button('discard'));
  const dialog = await screen.findByRole('alertdialog', { name: 'Discard proposal' });
  expect(dialog).toHaveTextContent('1 item leaves without changing anything.');
  expect(asked).not.toContain(DISCARD);
  Object.assign(answers, answersFor());
  await user.click(within(dialog).getByRole('button', { name: 'discard' }));
  await onCard();
  expect(bodies[asked.indexOf(DISCARD)]).toEqual({ id: 'p1' });
  expect(toast.success).not.toHaveBeenCalled();
});

test('a discard that failed keeps the dialog open with its reason; one of a replaced proposal closes it and reads again (#1411)', async () => {
  const user = userEvent.setup();
  const { answers } = await openPage(shownOf([SETUP]), { [DISCARD]: { status: 500, body: { error: 'boom' } } });
  await user.click(button('discard'));
  const dialog = await screen.findByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'discard' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('could not discard · the detail is in hive.log');
  Object.assign(answers, { [DISCARD]: refusal('stale_proposal') }, answersFor(shownOf([TEST], { id: 'p2', at: '2027-01-01T11:00:00.000Z' })));
  await user.click(within(dialog).getByRole('button', { name: 'discard' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(await screen.findByText(/^the session saved another proposal/)).toBeInTheDocument();
});
