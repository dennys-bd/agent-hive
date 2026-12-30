import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ReportHost } from '@/components/ReportDialog';
import { setLanguage } from '@/i18n';
import { postJson } from '@/lib/api';
import { openReport, type ReportPrefill, readOpenReport, resetReport } from '@/lib/report-store';
import { toast } from '@/lib/toast';
import type { ReportAttachments } from '../../src/types';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), postJson: vi.fn() }));

type User = ReturnType<typeof userEvent.setup>;
const ATTACHMENTS: ReportAttachments = { version: '0.1.0', os: 'macOS 26.2 · arm64', log: 'INFO <workspace-1> ready' };
// The toast's own text, unmasked, and what POST /report answers for it
const PREFILL: ReportPrefill = { title: 'Could not start the session', description: 'spawn claude ENOENT in /Users/ana/x', at: '14:32:08' };
const MASKED: ReportAttachments = { ...ATTACHMENTS, error: 'Could not start the session\nspawn claude ENOENT in <path>' };

beforeEach(() => {
  setLanguage('en');
  vi.mocked(postJson).mockResolvedValue(ATTACHMENTS);
});
afterEach(() => {
  resetReport();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function show(prefill?: ReportPrefill): void {
  render(<ReportHost />);
  act(() => openReport(prefill));
}
const dialog = (): HTMLElement => screen.getByRole('alertdialog');
const button = (name: RegExp): HTMLElement => within(dialog()).getByRole('button', { name });
const textbox = (name: string): HTMLElement => within(dialog()).getByRole('textbox', { name });
async function preview(user: User): Promise<HTMLTextAreaElement> {
  await user.click(button(/see what will be sent/));
  return textbox('the report, editable') as HTMLTextAreaElement;
}

test('an empty title disables open on GitHub with its hint; a title enables it; cancel keeps nothing; a blank open posts no error (#736)', async () => {
  const user = userEvent.setup();
  show();
  expect(postJson).toHaveBeenCalledWith('/report', {});
  expect(button(/open on GitHub/)).toBeDisabled();
  expect(within(dialog()).getByText('title missing')).toBeInTheDocument();
  await user.type(textbox('title'), 'Crash');
  expect(button(/open on GitHub/)).toBeEnabled();
  expect(within(dialog()).queryByText('title missing')).not.toBeInTheDocument();
  const cancels = within(dialog()).getAllByRole('button', { name: 'cancel' });
  await user.click(cancels[cancels.length - 1] as HTMLElement);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  act(() => openReport());
  expect(textbox('title')).toHaveValue('');
});

test('copy text copies the preview, reads copied and stays open (#736)', async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  show();
  await user.type(textbox('title'), 'Crash');
  const text = await preview(user);
  await waitFor(() => expect(text.value).toContain('### Environment'));
  await user.click(button(/copy text/));
  expect(writeText).toHaveBeenCalledWith(text.value);
  expect(await within(dialog()).findByRole('button', { name: /copied/ })).toBeInTheDocument();
});

test('an edited preview is the report: the form no longer overwrites it, and it is what is copied (#736)', async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  show();
  await user.type(textbox('title'), 'Crash');
  const text = await preview(user);
  await user.clear(text);
  await user.type(text, 'my own words');
  await user.type(textbox('title'), ' again');
  expect(text).toHaveValue('my own words');
  await user.click(button(/copy text/));
  expect(writeText).toHaveBeenCalledWith('my own words');
});

test('switching the type keeps the title and the text (#736)', async () => {
  const user = userEvent.setup();
  show();
  await user.type(textbox('title'), 'Themes');
  await user.type(textbox('what happened'), 'More of them');
  await user.click(within(dialog()).getByRole('radio', { name: 'suggestion' }));
  expect(textbox('title')).toHaveValue('Themes');
  expect(textbox('what you suggest')).toHaveValue('More of them');
});

test('opened from a toast: the toast\'s text goes to POST /report and only its masked answer fills the problem and the error row (#736, decision 4)', async () => {
  let answer = (_read: ReportAttachments): void => undefined;
  vi.mocked(postJson).mockReturnValue(new Promise((done) => { answer = done; }));
  show(PREFILL);
  expect(postJson).toHaveBeenCalledWith('/report', { error: 'Could not start the session\nspawn claude ENOENT in /Users/ana/x' });
  expect(textbox('title')).toHaveValue(''); // nothing unmasked shows while the answer is out
  expect(dialog()).not.toHaveTextContent('/Users/ana');
  await act(async () => answer(MASKED));
  expect(textbox('title')).toHaveValue('Could not start the session');
  expect(textbox('what happened')).toHaveValue('spawn claude ENOENT in <path>');
  expect(within(dialog()).getByRole('radio', { name: 'problem' })).toHaveAttribute('aria-checked', 'true');
  expect(within(dialog()).getByRole('checkbox', { name: /error.*Could not start the session: spawn claude ENOENT in <path> · 14:32:08/ })).toBeChecked();
  expect(within(dialog()).getByRole('checkbox', { name: /app version and OS.*Agent Hive 0\.1\.0/ })).toBeChecked();
});

test('a failed POST /report leaves out the version and OS, log and error rows, and the toast\'s text never shows (#736, decision 4)', async () => {
  vi.mocked(postJson).mockRejectedValue(new Error('report not built'));
  show(PREFILL);
  await waitFor(() => expect(postJson).toHaveBeenCalledTimes(1));
  await act(async () => undefined);
  expect(within(dialog()).queryAllByRole('checkbox')).toEqual([]);
  expect(textbox('title')).toHaveValue('');
  expect(dialog()).not.toHaveTextContent('/Users/ana');
});

test('open on GitHub copies the report, opens the prefilled issue with the masked description, toasts and closes (#736)', async () => {
  const user = userEvent.setup();
  vi.mocked(postJson).mockResolvedValue(MASKED);
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  show(PREFILL);
  await waitFor(() => expect(textbox('title')).toHaveValue('Could not start the session'));
  await user.click(button(/open on GitHub/));
  await waitFor(() => expect(readOpenReport()).toBeUndefined());
  const url = new URL(String(open.mock.calls[0]?.[0]));
  expect(`${url.origin}${url.pathname}`).toBe('https://github.com/dennys-bd/agent-hive/issues/new');
  expect(url.searchParams.get('template')).toBe('bug.yml');
  expect(url.searchParams.get('actual')).toBe('spawn claude ENOENT in <path>');
  expect(url.href).not.toContain('Users');
  expect(writeText.mock.calls[0]?.[0]).toContain('### Log (last 200 lines)');
  expect(writeText.mock.calls[0]?.[0]).not.toContain('/Users/ana');
  expect(toast).toHaveBeenCalledWith('Report on the clipboard', expect.objectContaining({ description: 'paste it into the issue description before creating it: the log does not fit in the URL.' }));
});

test('a clipboard refusal toasts without a report action and keeps the dialog open, the browser unopened (#736)', async () => {
  const user = userEvent.setup();
  vi.mocked(postJson).mockResolvedValue(MASKED);
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  show(PREFILL);
  await waitFor(() => expect(button(/open on GitHub/)).toBeEnabled());
  await user.click(button(/open on GitHub/));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('the clipboard refused the report', { action: null, cancel: null }));
  expect(open).not.toHaveBeenCalled();
  expect(dialog()).toBeInTheDocument();
});

test('after the preview is edited, open on GitHub sends no description in the URL: the edited report goes only to the clipboard (#736, decision 8)', async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  show();
  await user.type(textbox('title'), 'Crash');
  await user.type(textbox('what happened'), 'secret detail');
  const text = await preview(user);
  await user.clear(text);
  await user.type(text, 'my own words');
  await user.click(button(/open on GitHub/));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const url = new URL(String(open.mock.calls[0]?.[0]));
  expect(url.searchParams.has('actual')).toBe(false);
  expect(url.href).not.toContain('secret');
  expect(writeText).toHaveBeenCalledWith('my own words');
});
