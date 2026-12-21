import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from '@/lib/toast';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LongTextEditor } from '@/components/LongTextEditor';
import { setLanguage } from '@/i18n';
import { MAX_LONG_TEXT } from '../../src/field-values';
import type { ItemField, ProjectItem } from '../../src/types';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

const ITEM = 'sprint:abc1';
const ROW: ProjectItem = { itemId: ITEM, id: 'CU-abc1', title: 'Pager', body: '', url: 'https://app.clickup.com/t/abc1', labels: [], assignees: [], fields: {}, pullRequests: [] };
const ANSWER = { fields: [], row: ROW };
const jsonRes = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonRes(ANSWER));
beforeEach(() => {
  setLanguage('en');
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonRes(ANSWER));
  vi.mocked(toast.error).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const NOTES: ItemField = { name: 'Notes', type: 'longText', value: 'first line\n\n\nsecond line' };
const MOD = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey'; // the platform's own modifier, as DialogBase reads it
const values = (): unknown[] => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)).value);
function open(field: ItemField = NOTES) {
  const onWritten = vi.fn();
  render(<LongTextEditor itemId={ITEM} field={field} context="CU-abc1 Pager" onWritten={onWritten} />);
  fireEvent.click(screen.getByRole('button', { name: `edit ${field.name}` }));
  return onWritten;
}
const box = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Notes' });
const saveKey = (): void => { fireEvent.keyDown(box(), { key: 'Enter', [MOD]: true }); };

test('the cell shows three lines of plain text with blank lines collapsed; unset is the em dash (#1253)', () => {
  render(<LongTextEditor itemId={ITEM} field={NOTES} onWritten={vi.fn()} />);
  const cell = screen.getByRole('button', { name: 'edit Notes' });
  expect(cell.querySelector('.line-clamp-3')?.textContent).toBe('first line\nsecond line');
  render(<LongTextEditor itemId={ITEM} field={{ ...NOTES, name: 'Empty', value: null }} onWritten={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'edit Empty' })).toHaveTextContent('—');
});

test('the dialog: the field as title, the task as context, the textarea focused with the caret at the start, the hint (#1253)', () => {
  open();
  expect(screen.getByRole('alertdialog')).toHaveTextContent('CU-abc1 Pager');
  expect(box()).toHaveFocus();
  expect(box().selectionStart).toBe(0);
  expect(screen.getByText('accepts Markdown')).toBeInTheDocument();
});

test('Cmd/Ctrl+Enter saves and closes; unchanged closes with no write; only spaces writes null (#1253)', async () => {
  const onWritten = open();
  fireEvent.change(box(), { target: { value: 'new text' } });
  saveKey();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(values()).toEqual(['new text']);
  expect(onWritten).toHaveBeenCalledWith(ANSWER);
  fireEvent.click(screen.getByRole('button', { name: 'edit Notes' }));
  saveKey();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(values()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'edit Notes' }));
  fireEvent.change(box(), { target: { value: '   ' } });
  expect(screen.getByText('saving it empty clears the field')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(values()).toEqual(['new text', null]));
});

test('Escape and cancel drop the draft without asking (#1253)', () => {
  open();
  fireEvent.change(box(), { target: { value: 'draft' } });
  fireEvent.keyDown(box(), { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'edit Notes' }));
  expect(box()).toHaveValue(NOTES.value);
  fireEvent.click(screen.getAllByRole('button', { name: 'cancel' })[0]);
  expect(values()).toEqual([]);
});

test('required and empty, or over the limit: a wrong state, save disabled; the count from 90% (#1253)', () => {
  open({ ...NOTES, isRequired: true });
  fireEvent.change(box(), { target: { value: '' } });
  expect(screen.getByText('required field')).toBeInTheDocument();
  expect(box()).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('button', { name: 'save' })).toBeDisabled();
  fireEvent.change(box(), { target: { value: 'x'.repeat(MAX_LONG_TEXT + 1) } });
  expect(screen.getByText('text too long: 32,769 of 32,768 characters')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'save' })).toBeDisabled();
  fireEvent.change(box(), { target: { value: 'x'.repeat(Math.ceil(MAX_LONG_TEXT * 0.9)) } });
  expect(screen.getByText('29,492 of 32,768 characters')).toBeInTheDocument();
  expect(box()).toHaveAttribute('aria-invalid', 'false');
});

test('while it saves the textarea is read-only and Escape does nothing; a refusal keeps the dialog with the draft (#1253)', async () => {
  let answer: (res: Response) => void = () => {};
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { answer = resolve; }));
  open();
  fireEvent.change(box(), { target: { value: 'refused text' } });
  saveKey();
  await waitFor(() => expect(box()).toHaveAttribute('readonly'));
  expect(screen.getByText('saving…')).toBeInTheDocument();
  fireEvent.keyDown(box(), { key: 'Escape' });
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  await act(async () => { answer(jsonRes({ error: 'ClickUp refused the change' }, 502)); });
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  expect(box()).toHaveValue('refused text');
  expect(box()).not.toHaveAttribute('readonly');
});

test('a click on the overlay closes nothing and keeps the focus in the dialog (#1253)', () => {
  open();
  const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
  expect(overlay).not.toBeNull();
  expect(fireEvent.mouseDown(overlay as Element)).toBe(false); // the default prevented: the focus is not moved to the body
  fireEvent.click(overlay as Element);
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
});

test('read-only: the same three lines with no button (#1253)', () => {
  render(<LongTextEditor itemId={ITEM} field={{ ...NOTES, readOnly: true }} onWritten={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'edit Notes' })).not.toBeInTheDocument();
  expect(screen.getByText(/first line/)).toHaveClass('line-clamp-3');
});
