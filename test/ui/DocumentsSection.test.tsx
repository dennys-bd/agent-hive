import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DocumentsSection } from '@/components/DocumentsSection';
import { setLanguage } from '@/i18n';
import type { ActivityRecord, State } from '../../src/types';
import { withKeptRecord, withWork } from '../fixtures/work';
import { AWAITED, awaitingState } from './approval-state';
import { json } from './plugins-fixtures';

// #1315: a task's briefs and handoffs in its details

const AGO = new Date(Date.now() - 5 * 60_000).toISOString();
const COMMENT = 'https://github.com/acme/app/issues/1#issuecomment-1';
const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => json({ ok: true }));
const stateOf = (made: Partial<ActivityRecord>): State => withWork(awaitingState(), 'I1', {}, made);
const show = (made: Partial<ActivityRecord>) => render(<DocumentsSection task={AWAITED} state={stateOf(made)} />);
const section = (name: string) => screen.getByRole('group', { name }) as HTMLDetailsElement;
const summaryOf = (name: string): HTMLElement => section(name).querySelector('summary')!;

beforeEach(() => { setLanguage('en'); fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

test('nothing shows with no document; several show under one heading, in order, each closed (#1315)', () => {
  const { container, unmount } = show({ result: { spec: 'docs/s.md' } });
  expect(container).toBeEmptyDOMElement();
  unmount();
  show({ result: { handoff: 'h', design: 'd', brief: 'b' } });
  expect(screen.getByRole('heading', { name: 'handoffs & briefs' })).toBeInTheDocument();
  const groups = screen.getAllByRole('group') as HTMLDetailsElement[];
  expect(groups.map((g) => [g.getAttribute('aria-label'), g.open])).toEqual([['brief', false], ['design handoff', false], ['handoff', false]]);
});

test('a click opens the text in place, rendered with its headings, and another closes it; a rewrite while open shows the new text and stays open (#1315)', async () => {
  const user = userEvent.setup();
  const { rerender } = show({ result: { design: '## Design handoff: Task 1\n\n### Open\n\nnone' } });
  await user.click(summaryOf('design handoff'));
  expect(section('design handoff').open).toBe(true);
  expect(within(section('design handoff')).getByRole('heading', { name: 'Design handoff: Task 1' })).toBeInTheDocument();
  rerender(<DocumentsSection task={AWAITED} state={stateOf({ result: { design: '### Now' } })} />);
  expect(section('design handoff').open).toBe(true);
  expect(within(section('design handoff')).getByRole('heading', { name: 'Now' })).toBeInTheDocument();
  await user.click(summaryOf('design handoff'));
  expect(section('design handoff').open).toBe(false);
});

test('the closed line says the stage and the age, each left out when unknown (#1315)', () => {
  show({ result: { brief: 'b', design: 'd', handoff: 'h' }, documents: { brief: { stage: 'spec', at: AGO }, design: { at: AGO } } });
  expect(summaryOf('brief')).toHaveTextContent(/^briefspec · 5m ago$/);
  expect(summaryOf('design handoff')).toHaveTextContent(/^design handoff5m ago$/);
  expect(summaryOf('handoff')).toHaveTextContent(/^handoff$/);
});

test('the comment\'s link shows only with a url, outside the closed line, and opens in a new window (#1315)', () => {
  show({ result: { brief: 'b', design: 'd' }, copies: { brief: { commentId: 'c1', url: COMMENT }, design: { commentId: 'c2' } } });
  const link = screen.getByRole('link', { name: 'see comment' });
  expect(link).toHaveAttribute('href', COMMENT);
  expect(link).toHaveAttribute('target', '_blank');
  expect(section('brief')).toContainElement(link);
  expect(summaryOf('brief')).not.toContainElement(link);
  expect(screen.queryByRole('button', { name: 'try again' })).toBeNull();
});

test.each([undefined, true] as const)('a failed copy says so in the closed line and offers to try again, its toast closed or not (%s) (#1315)', async (isDismissed) => {
  const user = userEvent.setup();
  show({ result: { design: 'd' }, copies: { design: { commentId: 'c1', url: COMMENT, failedAt: AGO, ...(isDismissed ? { isDismissed } : {}) } } });
  expect(within(summaryOf('design handoff')).getByText('copy failed')).toHaveClass('text-destructive');
  expect(screen.getByText('the source did not accept the comment')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'see comment' })).toBeInTheDocument();
  await user.click(summaryOf('design handoff'));
  await user.click(screen.getByRole('button', { name: 'try again' }));
  await waitFor(() => expect(fetchMock.mock.calls.map(([path, init]) => [init?.method, path])).toEqual([['POST', '/tasks/I1/documents/design/copy']]));
});

test('a deleted activity\'s documents still open; the section reads in Portuguese (#1315)', async () => {
  setLanguage('pt');
  const user = userEvent.setup();
  const bare: State = { ...awaitingState(), activities: [], activityRecords: [] };
  render(<DocumentsSection task={AWAITED} state={withKeptRecord(bare, 'I1', 'old', { result: { designBrief: 'show it' }, documents: { designBrief: { stage: 'spec', at: AGO } } })} />);
  expect(screen.getByRole('heading', { name: 'handoffs e briefs' })).toBeInTheDocument();
  await user.click(summaryOf('brief de design'));
  expect(section('brief de design').open).toBe(true);
  expect(screen.getByText('show it')).toBeInTheDocument();
});
