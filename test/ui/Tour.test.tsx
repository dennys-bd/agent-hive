import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Tour } from '@/components/tour/Tour';
import { setLanguage, t } from '@/i18n';
import { readView, resetViewState } from '@/lib/view-state';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const NONE = { workspaces: 0, sources: 0, startedTasks: 0, isActivityOpen: false };
const AGENTS = [{ agent: 'claude' as const, available: true, version: '2.1.0' }];
const card = (n: number) => screen.queryByRole('dialog', { name: t('tour.step', { n, total: 7 }) });
const tour = (facts = NONE) => <Tour facts={facts} agents={AGENTS} tools={[]} onChecked={vi.fn(async () => undefined)} />;

beforeEach(() => setLanguage('en'));
afterEach(() => resetViewState());

test('on the step a new home\'s boot wrote, the tour opens on the tools step, 1 of 7, with the tools list (#657)', () => {
  resetViewState({ tour: { step: 'tools' } });
  render(tour());
  expect(card(1)).toHaveTextContent(t('tour.tools.title'));
  expect(screen.getByRole('list', { name: t('tour.tools.title') })).toBeInTheDocument();
});

test('with tour unset (a home that had its own file) or done the tour does not show (#657)', () => {
  resetViewState();
  const { unmount } = render(tour());
  expect(screen.queryByRole('dialog')).toBeNull();
  unmount();
  resetViewState({ tour: { done: true } });
  render(tour());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('skip tour sets it done and closes it (#657)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: { step: 'flow' } });
  render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.skip') }));
  expect([readView('tour'), screen.queryByRole('dialog')]).toEqual([{ done: true }, null]);
});

test('next moves the tools step on; the workspace step moves on by itself once a workspace exists, and writes where it is (#657)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: { step: 'tools' } });
  const { rerender } = render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.next') }));
  expect(card(2)).toHaveTextContent(t('tour.workspace.title'));
  expect(screen.queryByRole('button', { name: t('tour.next') })).toBeNull();
  rerender(tour({ ...NONE, workspaces: 1 }));
  await waitFor(() => expect(readView('tour')).toEqual({ step: 'source' }));
  expect(card(3)).toHaveTextContent(t('tour.source.title'));
});

test('the activity step moves on to automation once its activity is open (#657)', async () => {
  resetViewState({ tour: { step: 'activity' } });
  const { rerender } = render(tour({ ...NONE, workspaces: 1, startedTasks: 1 }));
  expect(card(6)).toHaveTextContent(t('tour.activity.title'));
  rerender(tour({ ...NONE, workspaces: 1, startedTasks: 1, isActivityOpen: true }));
  await waitFor(() => expect(readView('tour')).toEqual({ step: 'automation' }));
  expect(card(7)).toHaveTextContent(t('tour.automation.title'));
});

test('the last step finishes the tour, and leave on yellow ends it too (#657)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: { step: 'automation' } });
  const { unmount } = render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.done') }));
  expect(readView('tour')).toEqual({ done: true });
  unmount();
  resetViewState({ tour: { step: 'automation' } });
  render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.automation.keep') }));
  expect(readView('tour')).toEqual({ done: true });
});

test('a step whose control is on screen sits beside it; one whose control is not docks at the bottom right (#657)', async () => {
  resetViewState({ tour: { step: 'flow' } });
  const { unmount } = render(<><div data-tour="flow" />{tour()}</>);
  await waitFor(() => expect(card(4)?.style.left).not.toBe(''));
  unmount();
  resetViewState({ tour: { step: 'flow' } });
  render(tour());
  expect([card(4)?.style.left, card(4)?.style.right]).toEqual(['', '24px']);
});
