import { isValidElement, type MouseEvent } from 'react';
import { type Action, toast as sonner } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { noteFailure, resetFailures } from '@/lib/failed-requests';
import { refusalToast } from '@/lib/refusal-toast';
import { readOpenReport, resetReport } from '@/lib/report-store';
import { toast, toastFrom } from '@/lib/toast';
import { reportUiError } from '@/lib/ui-error-log';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(() => 1), { error: vi.fn(() => 2), success: vi.fn(() => 3) }) }));

const CLICK = {} as MouseEvent<HTMLButtonElement>;
const lastData = () => vi.mocked(sonner.error).mock.calls.at(-1)?.[1];
const lastReport = () => vi.mocked(reportUiError).mock.calls.at(-1)?.[0];

beforeEach(() => {
  setLanguage('en');
  vi.clearAllMocks();
});
afterEach(() => {
  resetReport();
  resetFailures();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
});

test('an error stays 15 seconds with a close and a copy button; what the call sets wins', () => {
  toast.error('boom');
  expect(lastData()).toMatchObject({ duration: 15_000, closeButton: true });
  expect(isValidElement(lastData()?.cancel)).toBe(true);
  const own: Action = { label: 'undo', onClick: vi.fn() };
  toast.error('boom', { duration: Number.POSITIVE_INFINITY, closeButton: false, cancel: own });
  expect(lastData()).toMatchObject({ duration: Number.POSITIVE_INFINITY, closeButton: false });
  expect(lastData()?.cancel).toBe(own);
  toast.error('boom', { cancel: null });
  expect(lastData()?.cancel).toBeNull();
});

test('every error is reported with its texts, its module, its window and its time', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-30T14:32:08.101Z'));
  expect(toastFrom('hooks/use-review').error('failed', { description: 'why' })).toBe(2);
  expect(lastReport()).toEqual({ title: 'failed', description: 'why', window: 'main', origin: 'hooks/use-review', at: '2026-12-30T14:32:08.101Z' });
  window.history.replaceState(null, '', '/?window=w1&activity=a1');
  toast.error('failed');
  expect(lastReport()).toMatchObject({ description: '', window: 'detached', origin: 'unknown' });
  toast.success('saved');
  expect(reportUiError).toHaveBeenCalledTimes(2);
});

test('a title that is a node is reported as no text, and has nothing to copy', () => {
  toast.error(<b>failed</b>);
  expect(lastReport()).toMatchObject({ title: '', description: '' });
  expect(lastData()?.cancel).toBeUndefined();
});

test('a toast that shows a request\'s refusal carries the request, from its title or its description', () => {
  noteFailure('already running', { path: '/tasks/a', status: 409 });
  toast.error('already running');
  expect(lastReport()?.request).toEqual({ path: '/tasks/a', status: 409 });
  toast.error('Could not start', { description: 'already running' });
  expect(lastReport()?.request).toEqual({ path: '/tasks/a', status: 409 });
  toast.error('another');
  expect(lastReport()).not.toHaveProperty('request');
});

test('toast.error adds the report… action; its click opens the report as a problem with the toast attached (#736)', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 1, 14, 32, 8));
  toast.error('Could not start the session', { description: 'spawn claude ENOENT' });
  expect(vi.mocked(sonner.error).mock.calls[0]?.[0]).toBe('Could not start the session');
  expect(lastData()?.description).toBe('spawn claude ENOENT');
  const action = lastData()?.action as Action;
  expect(action.label).toBe('report…');
  expect(readOpenReport()).toBeUndefined();
  action.onClick(CLICK);
  expect(readOpenReport()?.prefill).toEqual({ title: 'Could not start the session', description: 'spawn claude ENOENT', at: '14:32:08' });
});

test('a toast with a title alone has an empty description; each open gets a new key (#736)', () => {
  toast.error('boom');
  const action = lastData()?.action as Action;
  action.onClick(CLICK);
  const first = readOpenReport();
  expect(first?.prefill).toMatchObject({ title: 'boom', description: '' });
  action.onClick(CLICK);
  expect(readOpenReport()?.key).toBe((first?.key ?? 0) + 1);
});

test('a call with its own action keeps it; action null keeps no button (#736)', () => {
  const own: Action = { label: 'reopen', onClick: vi.fn() };
  toast.error('failed', { action: own });
  expect(lastData()?.action).toBe(own);
  toast.error('refused', { action: null });
  expect(lastData()?.action).toBeNull();
});

test('every other call goes to sonner as it is (#736)', () => {
  expect(toast('done', { description: 'ok' })).toBe(1);
  expect(sonner).toHaveBeenCalledWith('done', { description: 'ok' });
  expect(toast.success('saved')).toBe(3);
  expect(sonner.success).toHaveBeenCalledWith('saved');
});

test('a refusal that names Git for Windows has the short title and a button that opens its site; any other keeps the report action (#1320)', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  refusalToast(new Error('the local terminal needs Git for Windows: https://gitforwindows.org'));
  expect(vi.mocked(sonner.error).mock.calls.at(-1)?.[0]).toBe('the local terminal needs Git for Windows');
  const action = lastData()?.action as Action;
  expect(action.label).toBe('gitforwindows.org');
  action.onClick(CLICK);
  expect(open).toHaveBeenCalledWith('https://gitforwindows.org', '_blank', 'noreferrer');
  open.mockRestore();
  refusalToast(new Error('boom'));
  expect(vi.mocked(sonner.error).mock.calls.at(-1)?.[0]).toBe('boom');
  const report = lastData()?.action as Action;
  expect(report.label).toBe('report…');
});
