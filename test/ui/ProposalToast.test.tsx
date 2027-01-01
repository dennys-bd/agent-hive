import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProposalToastHost } from '@/components/ProposalToast';
import { setLanguage } from '@/i18n';
import { emitProposalEvent, openOffers, resetProposals, summariesNow } from '@/lib/proposals';
import { toast } from '@/lib/toast';
import { resetViewState } from '@/lib/view-state';
import type { ProposalSummary } from '../../src/types';
import { type Answers, serve } from './machines-fixtures';
import { ASKED, READY } from './proposal-kit';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// The toast of a proposal a session saved (#1410), once per proposal
const ROUTE = 'GET /workspaces/proposals';
const openSettings = vi.fn();
const shown = (): number => vi.mocked(toast.custom).mock.calls.length;
function start(...workspaces: ProposalSummary[]) {
  const answers: Answers = { [ROUTE]: { body: { workspaces } } };
  const { asked } = serve(answers);
  const view = render(<ProposalToastHost connected openSettings={openSettings} />);
  const reads = (n: number) => waitFor(() => {
    expect(asked.filter((route) => route === ROUTE)).toHaveLength(n);
    expect(summariesNow()).toEqual(workspaces); // landed, and not only sent: what the host knows is what it compares a later one with
  });
  const next = async (...changed: ProposalSummary[]): Promise<void> => {
    answers[ROUTE] = { body: { workspaces: changed } };
    await act(async () => { emitProposalEvent('hive'); });
    await waitFor(() => expect(summariesNow()).toEqual(changed));
  };
  return { ...view, answers, reads, next };
}
beforeEach(() => { setLanguage('en'); });
afterEach(() => { resetProposals(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('a proposal there when the page opens shows none; a new one shows one, and none on an apply, an ask or a discard (#1410)', async () => {
  const { reads, next } = start({ workspace: 'hive', proposal: READY });
  await reads(1);
  await next({ workspace: 'hive', proposal: { ...READY, left: 8, applied: 1 } });
  await next({ workspace: 'hive', asked: ASKED });
  await next({ workspace: 'hive' });
  expect(shown()).toBe(0);
  await next({ workspace: 'hive', proposal: { ...READY, id: 'p2' } });
  await waitFor(() => expect(shown()).toBe(1));
  await next({ workspace: 'hive' });
  await next({ workspace: 'hive', proposal: { ...READY, id: 'p2' } }); // a file that could not be read for a moment
  expect(shown()).toBe(1);
});

test('it names the workspace, the count and the kinds, and review closes it and opens the page (#1410)', async () => {
  const { reads, next } = start({ workspace: 'hive' });
  await reads(1);
  await next({ workspace: 'hive', proposal: READY });
  await waitFor(() => expect(shown()).toBe(1));
  render(vi.mocked(toast.custom).mock.calls[0]?.[0]('t1') as ReactElement);
  expect(screen.getByText("agent's proposal for hive")).toBeInTheDocument();
  expect(screen.getByText('9 items of setup, variables, and commands. nothing changes until you apply it, and it waits in settings › workspaces.')).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'review' }));
  expect(toast.dismiss).toHaveBeenCalledWith('t1');
  expect(openSettings).toHaveBeenCalledWith({ section: 'workspaces', proposal: 'hive' });
});

test('none while that workspace\'s proposal page is on screen, one while another\'s is (#1410)', async () => {
  const { reads, next } = start({ workspace: 'hive' }, { workspace: 'api' });
  await reads(1);
  render(<div data-proposal="hive" />);
  await next({ workspace: 'hive', proposal: READY }, { workspace: 'api' });
  expect(shown()).toBe(0);
  await next({ workspace: 'hive', proposal: READY }, { workspace: 'api', proposal: { ...READY, id: 'p2' } });
  await waitFor(() => expect(shown()).toBe(1));
});

test('an ask or a proposal closes the workspace\'s offer, so it does not come back (#1410)', async () => {
  resetViewState({ proposalOffers: ['hive', 'api', 'site'] });
  start({ workspace: 'hive', proposal: READY }, { workspace: 'api', asked: ASKED }, { workspace: 'site' });
  await waitFor(() => expect(openOffers()).toEqual(['site']));
});

test('it reads again once the stream is back, and after a read that failed (#1410)', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { answers, reads, rerender, next } = start({ workspace: 'hive' });
  await reads(1);
  rerender(<ProposalToastHost connected={false} openSettings={openSettings} />);
  rerender(<ProposalToastHost connected openSettings={openSettings} />);
  await reads(2);
  answers[ROUTE] = { status: 500, body: { error: 'boom' } };
  await act(async () => { emitProposalEvent('hive'); });
  await waitFor(() => expect(logged).toHaveBeenCalled());
  await next({ workspace: 'hive', proposal: READY });
  await waitFor(() => expect(shown()).toBe(1));
  logged.mockRestore();
});
