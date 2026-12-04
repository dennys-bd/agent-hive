import { act as run, renderHook, waitFor } from '@testing-library/react';
import { toast } from '@/lib/toast';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prPath, prReadError, UNKNOWN_RETRY_MS, usePr } from '@/hooks/use-pr';
import { emitPrReviewEvent, emitReadModelEvent } from '@/lib/review-events';
import type { PrView } from '@/lib/pr-view';
import type { PrChanges } from '../../src/types';
import { fakePrHive, type FakePrHive, PR, PR2, prChanges, prData, ROUTE } from './pr-harness';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } })); // the toasts are observable without a Toaster

let hive: FakePrHive;
beforeEach(() => { hive = fakePrHive(); vi.mocked(toast.error).mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const gets = (url: string): number => hive.calls.filter((c) => c.method === 'GET' && c.url === url).length;

test('prPath names a PR\'s routes under its repository, by the number its link holds (#758)', () => {
  expect(prPath(PR)).toBe(ROUTE);
  expect(prPath(PR2, '/review')).toBe('/repositories/github.com/acme%2Fapp/pulls/9/review');
});

test('usePr reads the PR and its file; a refresh keeps the PR shown until its answer; a prReview event of the link reads the file again (#592, #758)', async () => {
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.load.status).toBe('ready'));
  await waitFor(() => expect(result.current.review).toEqual(hive.review));
  expect(gets(ROUTE)).toBe(1);
  run(() => { void result.current.refresh(); });
  expect(result.current.load.status).toBe('ready');
  await waitFor(() => expect(gets(ROUTE)).toBe(2));
  emitPrReviewEvent(PR2);
  emitPrReviewEvent(PR);
  await waitFor(() => expect(gets(`${ROUTE}/review`)).toBe(2));
});

test('an answer that is no PR reads as an error, never as a PR (#592)', async () => {
  hive.pr = { ok: true } as unknown as PrView;
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.load).toEqual({ status: 'error', message: 'invalid answer from the server' }));
});

test('GitHub still computing mergeability: the PR is read once more after 3 s, and only once (#592)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  hive.pr = prData({ mergeState: 'unknown' });
  renderHook(() => usePr(PR, true));
  await waitFor(() => expect(gets(ROUTE)).toBe(1));
  await run(async () => { await vi.advanceTimersByTimeAsync(UNKNOWN_RETRY_MS); });
  await waitFor(() => expect(gets(ROUTE)).toBe(2));
  await run(async () => { await vi.advanceTimersByTimeAsync(UNKNOWN_RETRY_MS * 2); });
  expect(gets(ROUTE)).toBe(2);
});

test('a PR answer whose reviews, comments, body or approvals are malformed reads as an error, never a crash (#758)', async () => {
  for (const bad of [{ reviews: null }, { comments: 'x' }, { body: null }, { approvals: '1' }]) {
    hive.pr = { ...prData(), ...bad } as unknown as PrView;
    const { result, unmount } = renderHook(() => usePr(PR, true));
    await waitFor(() => expect(result.current.load).toEqual({ status: 'error', message: 'invalid answer from the server' }));
    unmount();
  }
});

test('the unknown-mergeability retry is armed again for another PR: a new url is read once more too (#592)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  hive.pr = prData({ mergeState: 'unknown' });
  const { rerender } = renderHook(({ url }) => usePr(url, true), { initialProps: { url: PR } });
  await waitFor(() => expect(gets(ROUTE)).toBe(1));
  await run(async () => { await vi.advanceTimersByTimeAsync(UNKNOWN_RETRY_MS); });
  await waitFor(() => expect(gets(ROUTE)).toBe(2));
  const other = '/repositories/github.com/acme%2Fapp/pulls/9';
  hive.pr = prData({ url: PR2, mergeState: 'unknown' });
  rerender({ url: PR2 });
  await waitFor(() => expect(gets(other)).toBe(1));
  await run(async () => { await vi.advanceTimersByTimeAsync(UNKNOWN_RETRY_MS); });
  await waitFor(() => expect(gets(other)).toBe(2));
});

const failed = (status?: number): Error => Object.assign(new Error('gh api graphql: raw GitHub text'), status === undefined ? {} : { status });
const GITHUB = "Couldn't read this PR from GitHub. Try again in a moment.";
const MR = 'https://gitlab.com/acme/platform/app/-/merge_requests/3';

test('prReadError names a failed read by its status alone: 404, 409, 413, 502 and 503 their own copy; anything else, a network failure included, unexpected (#849); the host is the link\'s (#1062)', () => {
  expect([404, 409, 413, 502, 503].map((status) => prReadError(failed(status), PR))).toEqual([
    'This PR was not found on GitHub.', 'The PR changed while it was read. Refresh.', "This PR's diff is too large to show.", GITHUB, GITHUB,
  ]);
  expect([prReadError(failed(500), PR), prReadError(failed(400), PR), prReadError(failed(), PR), prReadError(new TypeError('Failed to fetch'), PR), prReadError('boom', PR)])
    .toEqual(Array(5).fill('Unexpected error.'));
  expect([404, 502].map((status) => prReadError(failed(status), MR))).toEqual([
    'This PR was not found on GitLab.', "Couldn't read this PR from GitLab. Try again in a moment.",
  ]);
});

test('a failed first read shows the error screen with the human copy and no toast (#849)', async () => {
  hive.answers[`GET ${ROUTE}`] = { status: 404, body: { error: 'PR não encontrado' } };
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.load).toEqual({ status: 'error', message: 'This PR was not found on GitHub.' }));
  await waitFor(() => expect(result.current.review).toEqual(hive.review));
  expect(toast.error).not.toHaveBeenCalled();
});

test('a failed refresh after a read keeps the PR and shows one toast with the human copy, never GitHub\'s text (#849)', async () => {
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.load.status).toBe('ready'));
  hive.answers[`GET ${ROUTE}`] = { status: 502, body: { error: "gh api graphql: Could not resolve head ref 'feature'" } };
  await run(async () => { await result.current.refresh(); });
  expect(result.current.load.status).toBe('ready');
  expect(vi.mocked(toast.error).mock.calls).toEqual([[GITHUB]]);
});

test('a failed read of the review file toasts the human copy (#849)', async () => {
  hive.answers[`GET ${ROUTE}/review`] = { status: 500, body: { error: 'EACCES: permission denied' } };
  renderHook(() => usePr(PR, true));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Unexpected error.'));
});

const CHANGES = `${ROUTE}/changes`;

test('usePr reads the changes beside the PR; a pullChanges event of its repository reads them again, another repository does not (#497)', async () => {
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.changes).toEqual({ status: 'ready', changes: hive.changes }));
  expect(gets(CHANGES)).toBe(1);
  run(() => { emitReadModelEvent({ repository: 'acme/other', kinds: ['pullChanges'] }); });
  run(() => { emitReadModelEvent({ repository: 'acme/app', kinds: ['pullChanges'] }); });
  await waitFor(() => expect(gets(CHANGES)).toBe(2));
});

test('a failed changes read is the changes\' error with the human copy, never a toast; the PR stays read (#497)', async () => {
  hive.answers[`GET ${CHANGES}`] = { status: 413, body: { error: 'diff grande demais para o visualizador' } };
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.changes).toEqual({ status: 'error', message: "This PR's diff is too large to show." }));
  expect(result.current.load.status).toBe('ready');
  expect(toast.error).not.toHaveBeenCalled();
});

test('an answer that is no changes reads as an error (#497)', async () => {
  hive.changes = { head: 1 } as unknown as PrChanges;
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.changes).toEqual({ status: 'error', message: 'invalid answer from the server' }));
});

test('fields naming a head the changes were not read at read the changes once more, once per head (#497)', async () => {
  hive.changes = prChanges({ head: 'e'.repeat(40) });
  renderHook(() => usePr(PR, true));
  await waitFor(() => expect(gets(CHANGES)).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(gets(CHANGES)).toBe(2);
});

test('refresh reads the PR and its changes, the changes past the server\'s cooldown (#497)', async () => {
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.changes.status).toBe('ready'));
  await run(async () => { await result.current.refresh(); });
  expect([gets(ROUTE), gets(`${CHANGES}?fresh=1`)]).toEqual([2, 1]);
});

test('a failed re-read of the changes keeps the diff shown and toasts the human copy; the tab\'s error is only for a first read (#497)', async () => {
  const { result } = renderHook(() => usePr(PR, true));
  await waitFor(() => expect(result.current.changes).toEqual({ status: 'ready', changes: hive.changes }));
  hive.answers[`GET ${CHANGES}?fresh=1`] = { status: 502, body: { error: 'gh api graphql: raw' } };
  await run(async () => { await result.current.refresh(); });
  expect(result.current.changes).toEqual({ status: 'ready', changes: hive.changes });
  expect(vi.mocked(toast.error).mock.calls).toEqual([[GITHUB]]);
});

test('prPath builds the route under the link\'s host, a GitLab MR\'s full path in one segment (#1045, decision 11)', () => {
  expect(prPath('https://gitlab.com/acme/platform/app/-/merge_requests/3', '/checks')).toBe('/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/3/checks');
  expect(prPath('https://github.com/acme/app/pull/9')).toBe('/repositories/github.com/acme%2Fapp/pulls/9');
});
