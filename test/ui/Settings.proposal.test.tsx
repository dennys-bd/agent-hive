import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { clearAskedSession, useAskedTarget } from '@/lib/open-workspace';
import { refreshProposals, resetProposals } from '@/lib/proposals';
import type { SettingsView } from '@/lib/settings-sections';
import type { ProposalSummary, State } from '../../src/types';
import { taskPairOf } from '../fixtures/work';
import { serve } from './machines-fixtures';
import { hiveState, KEPT, READY, SETUP, shownOf } from './proposal-kit';
import { infoWith, ws } from './settings-info-fixture';

// The proposal page, a member of Settings' own view (#1410): its header, its ways back and its session
const INFO = infoWith([ws('hive', 'local'), ws('api', 'local')]);
const PAGE: SettingsView = { section: 'workspaces', proposal: 'hive' };
const title = (): HTMLElement => screen.getByRole('heading', { level: 1 });
const Target = () => <output>{useAskedTarget()?.sessionId ?? 'none'}</output>;
const onCancel = vi.fn();
const page = (view: SettingsView, state: State = hiveState([], [KEPT])) =>
  <><Settings info={INFO} state={state} view={view} onSaved={vi.fn()} onCancel={onCancel} /><Target /></>;
async function withSummaries(...workspaces: ProposalSummary[]): Promise<void> {
  const pending = workspaces.find((each) => each.workspace === 'hive')?.proposal;
  const proposal = pending && shownOf([SETUP], { id: pending.id, at: pending.at, session: pending.session });
  serve({ 'GET /workspaces/proposals': { body: { workspaces } }, 'GET /workspaces/hive/proposal': { body: { proposal } } });
  await act(() => refreshProposals());
}
beforeEach(() => { setLanguage('en'); onCancel.mockClear(); });
afterEach(() => { act(() => clearAskedSession()); resetProposals(); vi.unstubAllGlobals(); });

test('the page shows its header; the workspace\'s crumb goes back to its card, and the first one to the list (#1410)', async () => {
  const user = userEvent.setup();
  await withSummaries({ workspace: 'hive', proposal: READY });
  const { rerender } = render(page(PAGE));
  expect(title()).toHaveTextContent('proposal for hive');
  expect(screen.getByText(/^claude 750fe5b0 · .* ago · each item changes only when you apply it$/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'hive' }));
  await waitFor(() => expect(screen.getByRole('region', { name: 'hive' })).toHaveClass('setting-highlight'));
  rerender(page({ ...PAGE }));
  await user.click(within(screen.getByRole('navigation', { name: t('settings.source.crumb') })).getByRole('button', { name: t('settings.section.workspaces') }));
  expect(title()).toHaveTextContent(t('settings.section.workspaces'));
});

test('with no pending proposal, or a workspace that is not saved, the view reads as the list (#1410)', async () => {
  await withSummaries({ workspace: 'hive' });
  const { rerender } = render(page(PAGE));
  expect(title()).toHaveTextContent(t('settings.section.workspaces'));
  rerender(page({ section: 'workspaces', proposal: 'ghost' }));
  expect(title()).toHaveTextContent(t('settings.section.workspaces'));
});

test('a view with a workspace lands on its card (#1410)', async () => {
  await withSummaries();
  render(page({ section: 'workspaces', workspace: 'api' }));
  await waitFor(() => expect(screen.getByRole('region', { name: 'api' })).toHaveClass('setting-highlight'));
});

test('open the session leaves at once with nothing unsaved (#1410)', async () => {
  const user = userEvent.setup();
  await withSummaries({ workspace: 'hive', proposal: READY });
  render(page(PAGE));
  await user.click(screen.getByRole('button', { name: 'open the session' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(screen.getByText(KEPT.id)).toBeInTheDocument();
});

test('with an unsaved edit, which the page kept, it asks first; backing out opens nothing, then or on a plain leave (#1410)', async () => {
  const user = userEvent.setup();
  await withSummaries({ workspace: 'hive', proposal: READY });
  const { rerender } = render(page({ section: 'workspaces' }));
  await user.type(screen.getByLabelText(`${t('settings.workspaces.name')} 2`), '2');
  rerender(page(PAGE));
  await user.click(screen.getByRole('button', { name: 'open the session' }));
  await screen.findByRole('alertdialog');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect([onCancel.mock.calls.length, screen.getByText('none').textContent]).toEqual([0, 'none']);
  await user.click(screen.getByRole('button', { name: t('settings.back') }));
  await user.click(await screen.findByRole('button', { name: t('settings.discard.confirm') }));
  expect([onCancel.mock.calls.length, screen.getByText('none').textContent]).toEqual([1, 'none']);
});

test('discarding the edit on the way opens the session (#1410)', async () => {
  const user = userEvent.setup();
  await withSummaries({ workspace: 'hive', proposal: READY });
  const { rerender } = render(page({ section: 'workspaces' }));
  await user.type(screen.getByLabelText(`${t('settings.workspaces.name')} 2`), '2');
  rerender(page(PAGE));
  await user.click(screen.getByRole('button', { name: 'open the session' }));
  await user.click(await screen.findByRole('button', { name: t('settings.discard.confirm') }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(screen.getByText(KEPT.id)).toBeInTheDocument();
});

test('a proposal that closes leaves the page for good: the workspace\'s next one does not replace the list (#1410)', async () => {
  await withSummaries({ workspace: 'hive', proposal: READY });
  render(page(PAGE));
  expect(title()).toHaveTextContent('proposal for hive');
  await withSummaries({ workspace: 'hive' });
  expect(title()).toHaveTextContent(t('settings.section.workspaces'));
  await withSummaries({ workspace: 'hive', proposal: { ...READY, id: 'p2' } });
  expect(title()).toHaveTextContent(t('settings.section.workspaces'));
});

test('a task\'s session the dashboard no longer lists has no button to open it, though the state keeps it (#1410)', async () => {
  const { activity, record } = taskPairOf('I1', { worktreeGone: true }, { sessions: [KEPT] });
  await withSummaries({ workspace: 'hive', proposal: { ...READY, session: { ...READY.session, activityId: activity.id } } });
  const state = hiveState();
  render(page(PAGE, { ...state, activities: [...state.activities, activity], activityRecords: [...state.activityRecords, record] }));
  expect(title()).toHaveTextContent('proposal for hive');
  expect(screen.queryByRole('button', { name: 'open the session' })).not.toBeInTheDocument();
});

test('a proposal whose session is gone has no button to open it (#1410)', async () => {
  await withSummaries({ workspace: 'hive', proposal: READY });
  render(page(PAGE, { ...hiveState(), activities: [] }));
  expect(title()).toHaveTextContent('proposal for hive');
  expect(screen.queryByRole('button', { name: 'open the session' })).not.toBeInTheDocument();
});
