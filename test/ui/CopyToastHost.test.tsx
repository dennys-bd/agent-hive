import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CopyToastHost } from '@/components/CopyToastHost';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';
import type { CopiedKind, DocumentCopy, State } from '../../src/types';
import { withWork } from '../fixtures/work';
import { awaitingState } from './approval-state';
import { json } from './plugins-fixtures';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

// #1262: a copy fails behind a worker, so the toast follows the state and not a click
const FIRST = '2026-12-20T10:00:00.000Z';
const LATER = '2026-12-20T11:00:00.000Z';
const ID = 'copy:I1:design';
const stateOf = (copies: Partial<Record<CopiedKind, DocumentCopy>>): State => withWork(awaitingState(), 'I1', {}, { copies });
const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => json({ ok: true }));
const sent = () => fetchMock.mock.calls.map(([path, init]) => [init?.method, path]);
const shown = () => vi.mocked(toast.error).mock.calls;
type ExternalToast = NonNullable<Parameters<typeof toast.error>[1]>;
const last = (): ExternalToast => shown().at(-1)?.[1] as ExternalToast;

beforeEach(() => {
  setLanguage('pt');
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.dismiss).mockClear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

test('a failed copy names the document and the task, once, and stays until closed; a later failure of the same document takes its place (#1262)', () => {
  const { rerender } = render(<CopyToastHost state={undefined} />);
  rerender(<CopyToastHost state={stateOf({ design: { commentId: 'c1' } })} />);
  expect(shown()).toEqual([]);
  rerender(<CopyToastHost state={stateOf({ design: { failedAt: FIRST } })} />);
  rerender(<CopyToastHost state={stateOf({ design: { failedAt: FIRST } })} />);
  expect(shown()).toHaveLength(1);
  expect(shown()[0][0]).toBe('Não foi possível copiar o handoff de design de #1 para a source');
  expect(last()).toMatchObject({ id: ID, duration: Number.POSITIVE_INFINITY, closeButton: true, description: 'A source não aceitou o comentário. O documento está salvo na tarefa; o detalhe fica no hive.log.' });
  rerender(<CopyToastHost state={stateOf({ design: { failedAt: LATER } })} />);
  expect(shown().map(([, data]) => data?.id)).toEqual([ID, ID]);
});

test('try again posts the copy, and closing it clears the failure for every window (#1262)', async () => {
  render(<CopyToastHost state={stateOf({ design: { failedAt: FIRST } })} />);
  (last().action as unknown as { onClick(): void }).onClick();
  await waitFor(() => expect(sent()).toEqual([['POST', '/tasks/I1/documents/design/copy']]));
  last().onDismiss?.({ id: ID });
  await waitFor(() => expect(sent()[1]).toEqual(['DELETE', '/tasks/I1/documents/design/copy']));
});

test('a failure gone from the state takes its toast away, and that is no close of the user\'s (#1262)', () => {
  const { rerender } = render(<CopyToastHost state={stateOf({ brief: { failedAt: FIRST } })} />);
  const { onDismiss } = last();
  rerender(<CopyToastHost state={stateOf({ brief: { commentId: 'c1' } })} />);
  expect(vi.mocked(toast.dismiss).mock.calls).toEqual([['copy:I1:brief']]);
  onDismiss?.({ id: 'copy:I1:brief' }); // sonner calls it for a toast the code takes away too
  expect(sent()).toEqual([]);
});

test('a closed failure stays closed after a broadcast and a remount; a new failure shows again (#1315)', () => {
  const closed = stateOf({ design: { failedAt: FIRST, isDismissed: true } });
  const { rerender, unmount } = render(<CopyToastHost state={stateOf({ design: { failedAt: FIRST } })} />);
  rerender(<CopyToastHost state={closed} />);
  rerender(<CopyToastHost state={{ ...closed }} />);
  unmount();
  const again = render(<CopyToastHost state={closed} />);
  expect(shown()).toHaveLength(1);
  again.rerender(<CopyToastHost state={stateOf({ design: { failedAt: LATER } })} />);
  expect(shown()).toHaveLength(2);
});
