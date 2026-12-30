import { act, renderHook } from '@testing-library/react';
import { toast } from '@/lib/toast';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { closeDecomposition, openDecomposition, useDecompositionWrite, useOpenDecomposition, writeDecomposition } from '@/hooks/use-decomposition-write';
import { setLanguage } from '@/i18n';
import { forgetApprovalPrs, readApprovalPrs, shownHeads } from '@/lib/approval-prs';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

// The decomposition write's store (#781): the write outlives the dialog, and its failure reaches a closed dialog as one toast.
const ID = 'a-I1';
const CHOICE = { source: 'board', column: 'Backlog' };
const TRANSIENT = 'O GitHub não respondeu. As issues já criadas ficam: clique em "criar issues" de novo para continuar de onde parou.';
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let answer: () => Response | Promise<Response> = () => json({ ok: true });
const fetchMock = vi.fn(async () => answer());
const read = () => renderHook(() => ({ write: useDecompositionWrite(ID), open: useOpenDecomposition() }));
const actionOf = (options: unknown): { label: string; onClick(): void } => (options as { action: { label: string; onClick(): void } }).action;

beforeEach(() => {
  setLanguage('pt');
  answer = () => json({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  vi.mocked(toast.error).mockClear();
});
afterEach(() => vi.unstubAllGlobals());

test('closing while the write runs sends no request and its promise still settles; a success shows nothing (#781)', async () => {
  let release = (): void => undefined;
  answer = () => new Promise((resolve) => { release = () => resolve(json({ ok: true })); });
  const { result } = read();
  let written: Promise<void> = Promise.resolve();
  act(() => { openDecomposition(ID, '#1'); written = writeDecomposition(ID, CHOICE); closeDecomposition(ID); });
  expect(result.current).toMatchObject({ write: { isOpen: false, isRunning: true }, open: undefined });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { release(); await written; });
  expect(result.current.write).toMatchObject({ isOpen: false, isRunning: false });
  expect(result.current.write.error).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
});

test('a second start while the write runs posts nothing (#781)', async () => {
  let release = (): void => undefined;
  answer = () => new Promise((resolve) => { release = () => resolve(json({ ok: true })); });
  act(() => openDecomposition(ID, '#1'));
  const first = writeDecomposition(ID, CHOICE);
  await writeDecomposition(ID, CHOICE);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { release(); await first; });
});

test('a write that fails with the dialog closed fires one error toast titled with the ref, the inline text as its description; reabrir opens it with the error and nothing running (#781)', async () => {
  answer = () => json({ error: 'stream error: REFUSED_STREAM', code: 'transient' }, 502);
  const { result } = read();
  await act(async () => { openDecomposition(ID, '#678'); const written = writeDecomposition(ID, CHOICE); closeDecomposition(ID); await written; });
  expect(toast.error).toHaveBeenCalledTimes(1);
  const [title, options] = vi.mocked(toast.error).mock.calls[0]!;
  expect([title, options?.description, actionOf(options).label]).toEqual(['A criação das issues de #678 parou', TRANSIENT, 'reabrir']);
  expect(result.current.write.error).toBe(TRANSIENT);
  expect(options?.id).toBe('decomposition-a-I1');
  act(() => actionOf(options).onClick());
  // reopened, the write keeps the choice it started with, so a second press resumes it there; the toast goes
  expect(result.current).toMatchObject({ open: ID, write: { isOpen: true, isRunning: false, error: TRANSIENT, choice: CHOICE } });
  expect(toast.dismiss).toHaveBeenCalledWith('decomposition-a-I1');
});

test('a failure with the dialog open stays in the store, with no toast: a 502 adds the recovery sentence, a 409 keeps the words alone (#781)', async () => {
  const { result } = read();
  act(() => openDecomposition(ID, '#1'));
  answer = () => json({ error: 'Resource not accessible by integration' }, 502);
  await act(() => writeDecomposition(ID, CHOICE));
  // a full stop joins words that carry none, as the screen shows
  expect(result.current.write.error).toBe('Resource not accessible by integration. As issues já criadas ficam: clique em "criar issues" de novo para continuar de onde parou.');
  answer = () => json({ error: 'as issues desta decomposição já estão sendo criadas' }, 409);
  await act(() => writeDecomposition(ID, CHOICE));
  expect(result.current.write).toMatchObject({ isOpen: true, isRunning: false, error: 'as issues desta decomposição já estão sendo criadas' });
  expect(toast.error).not.toHaveBeenCalled();
});

test('opening another activity\'s dialog closes the first, so a failure of its write toasts (#781)', async () => {
  answer = () => json({ error: 'Bad credentials' }, 502);
  const { result } = read();
  await act(async () => { openDecomposition(ID, '#1'); const written = writeDecomposition(ID, CHOICE); openDecomposition('a-I2', '#2'); await written; });
  expect(result.current).toMatchObject({ open: 'a-I2', write: { isOpen: false } });
  expect(toast.error).toHaveBeenCalledTimes(1);
});

test('a hive write posts the hive and its entry; failing with the hive code it keeps the fixed hiveFailed text, and closed it toasts with the hive title; another failure keeps its handling (#784)', async () => {
  const HIVE_CHOICE = { source: 'hive', entry: { flow: 'main' } };
  const HIVE_FAILED = 'As tarefas não foram todas criadas. As já criadas ficam: clique em "criar tarefas" de novo para continuar de onde parou.';
  answer = () => json({ error: 'a task of the decomposition was not created: its stage or its parent is gone', code: 'hive' }, 502);
  const { result } = read();
  act(() => openDecomposition(ID, 'HIVE-1'));
  await act(() => writeDecomposition(ID, HIVE_CHOICE));
  expect(fetchMock).toHaveBeenCalledWith('/activities/a-I1/decomposition', expect.objectContaining({ body: JSON.stringify(HIVE_CHOICE) }));
  expect(result.current.write.error).toBe(HIVE_FAILED);
  expect(toast.error).not.toHaveBeenCalled();
  await act(async () => { const written = writeDecomposition(ID, HIVE_CHOICE); closeDecomposition(ID); await written; });
  const [title, options] = vi.mocked(toast.error).mock.calls[0]!;
  expect([title, options?.description]).toEqual(['A criação das tarefas de HIVE-1 parou', HIVE_FAILED]);
  answer = () => json({ error: 'as tarefas desta decomposição já estão sendo criadas' }, 409);
  act(() => openDecomposition(ID, 'HIVE-1'));
  await act(() => writeDecomposition(ID, HIVE_CHOICE));
  expect(result.current.write.error).toBe('as tarefas desta decomposição já estão sendo criadas');
});

test('any failed write that also merges reads the PRs again: it may have pushed before it stopped; one that only creates does not (#1352)', async () => {
  const reads = (): number => fetchMock.mock.calls.filter((call) => String((call as unknown[])[0]).endsWith('/approval/merge')).length;
  answer = () => json({ error: 'Bad credentials' }, 502);
  act(() => openDecomposition(ID, '#1'));
  await act(() => writeDecomposition(ID, CHOICE));
  expect(reads()).toBe(0);
  await act(() => writeDecomposition(ID, CHOICE, { methods: {}, heads: {} }));
  expect(reads()).toBe(1);
});

test('a failed write leaves the commit already shown, so a push nobody saw refuses the next press; the merge\'s own refusal takes the new one (#1352)', async () => {
  const PR = 'https://github.com/acme/docs/pull/88';
  let head = 'a';
  let failure = (): Response => json({ error: 'GitHub is down' }, 502);
  fetchMock.mockImplementation((async (url: string) => (url.endsWith('/approval/merge') ? json({ prs: [{ url: PR, methods: ['squash'], head }] }) : failure())) as unknown as typeof fetchMock);
  forgetApprovalPrs();
  await readApprovalPrs(ID);
  head = 'b';
  await act(() => writeDecomposition(ID, CHOICE, { methods: {}, heads: {} }));
  await act(async () => undefined);
  expect(shownHeads(ID, [PR])).toEqual({ [PR]: 'a' });
  failure = () => json({ error: 'the PR changed', code: 'merge' }, 409);
  await act(() => writeDecomposition(ID, CHOICE, { methods: {}, heads: {} }));
  await vi.waitFor(() => expect(shownHeads(ID, [PR])).toEqual({ [PR]: 'b' }));
  fetchMock.mockImplementation(async () => answer());
});
