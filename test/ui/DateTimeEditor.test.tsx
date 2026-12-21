import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FieldEditor } from '@/components/FieldEditor';
import { setLanguage } from '@/i18n';
import { instantOf } from '@/lib/field-datetime';
import type { ItemField, ProjectItem } from '../../src/types';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

const ITEM = 'sprint:abc1';
const ROW: ProjectItem = { itemId: ITEM, id: 'CU-abc1', title: 'Pager', body: '', url: 'https://app.clickup.com/t/abc1', labels: [], assignees: [], fields: {}, pullRequests: [] };
const jsonRes = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonRes({ fields: [], row: ROW }));
beforeEach(() => {
  setLanguage('en');
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

// 10:30 on 2026-12-25 in the machine's own timezone, whatever it is
const DUE: ItemField = { name: 'Due date', type: 'datetime', value: new Date(2026, 11, 25, 10, 30).toISOString(), isTimeOptional: true };
const values = (): unknown[] => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)).value);
function open(field: ItemField) {
  const onWritten = vi.fn();
  render(<FieldEditor itemId={ITEM} field={field} onWritten={onWritten} />);
  fireEvent.click(screen.getByRole('button', { name: `edit ${field.name}` }));
  return onWritten;
}
const dateInput = (): HTMLInputElement => screen.getByLabelText('Due date, date');
const timeInput = (): HTMLInputElement => screen.getByLabelText('Due date, time');

test('the cell shows the local date and time; a click opens both inputs, the date focused (#1253)', () => {
  render(<FieldEditor itemId={ITEM} field={DUE} onWritten={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'edit Due date' })).toHaveTextContent('2026-12-25 10:30');
  fireEvent.click(screen.getByRole('button', { name: 'edit Due date' }));
  expect(dateInput()).toHaveFocus();
  expect(dateInput()).toHaveValue('2026-12-25');
  expect(timeInput()).toHaveValue('10:30');
});

test('Enter saves with the date\'s offset and returns the focus to the cell; an unchanged value writes nothing (#1253)', async () => {
  const onWritten = open(DUE);
  fireEvent.change(timeInput(), { target: { value: '11:00' } });
  fireEvent.keyDown(timeInput(), { key: 'Enter' });
  await waitFor(() => expect(onWritten).toHaveBeenCalled());
  expect(values()).toEqual([instantOf('2026-12-25', '11:00')]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'edit Due date' })).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'edit Due date' }));
  fireEvent.keyDown(dateInput(), { key: 'Enter' });
  expect(values()).toHaveLength(1);
});

test('no time empties the time and the next save writes the day; Escape cancels (#1253)', async () => {
  open(DUE);
  fireEvent.click(screen.getByRole('button', { name: 'no time' }));
  expect(timeInput()).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'no time' })).not.toBeInTheDocument();
  fireEvent.keyDown(dateInput(), { key: 'Enter' });
  await waitFor(() => expect(values()).toEqual(['2026-12-25']));
  fireEvent.click(screen.getByRole('button', { name: 'edit Due date' }));
  fireEvent.change(dateInput(), { target: { value: '2026-12-31' } });
  fireEvent.keyDown(dateInput(), { key: 'Escape' });
  expect(screen.queryByLabelText('Due date, date')).not.toBeInTheDocument();
  expect(values()).toHaveLength(1);
});

test('clear writes null at once, and is absent on a required or unset field (#1253)', async () => {
  open(DUE);
  fireEvent.click(screen.getByRole('button', { name: 'clear' }));
  await waitFor(() => expect(values()).toEqual([null]));
  render(<FieldEditor itemId={ITEM} field={{ ...DUE, name: 'Start', value: null }} onWritten={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'edit Start' }));
  expect(screen.queryByRole('button', { name: 'clear' })).not.toBeInTheDocument();
});

test('a time required and left empty writes nothing: the error, aria-invalid and the focus on the time (#1253)', async () => {
  open({ name: 'Due date', type: 'datetime', value: null });
  fireEvent.change(dateInput(), { target: { value: '2026-12-25' } });
  fireEvent.keyDown(dateInput(), { key: 'Enter' });
  expect(screen.getByText('complete the time')).toBeInTheDocument();
  expect(timeInput()).toHaveAttribute('aria-invalid', 'true');
  expect(timeInput()).toHaveAttribute('aria-describedby', screen.getByText('complete the time').id);
  expect(timeInput()).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'no time' })).not.toBeInTheDocument();
  expect(values()).toEqual([]);
});

test('moving between the inputs is not leaving; leaving both saves, and an untouched editor just closes (#1253)', async () => {
  const user = userEvent.setup();
  render(<><FieldEditor itemId={ITEM} field={DUE} onWritten={vi.fn()} /><button type="button">elsewhere</button></>);
  await user.click(screen.getByRole('button', { name: 'edit Due date' }));
  await user.tab();
  expect(timeInput()).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'elsewhere' }));
  expect(screen.queryByLabelText('Due date, date')).not.toBeInTheDocument();
  expect(values()).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'edit Due date' }));
  fireEvent.change(dateInput(), { target: { value: '2026-12-26' } });
  await user.click(screen.getByRole('button', { name: 'elsewhere' }));
  await waitFor(() => expect(values()).toEqual([instantOf('2026-12-26', '10:30')]));
  expect(screen.getByRole('button', { name: 'elsewhere' })).toHaveFocus();
});
