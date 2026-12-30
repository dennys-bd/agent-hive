import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushUiErrors, reportUiError, resetUiErrors } from '@/lib/ui-error-log';
import type { UiError } from '../../src/ui-errors';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/ui-error-log', async (importOriginal) => importOriginal()); // test/ui/setup.ts replaces it in every other file

const PREFIX = 'hive.ui-error.';
const START = Date.UTC(2026, 11, 30, 14, 0, 0);
const error = (title: string, over: Partial<UiError> = {}): UiError =>
  ({ title, description: '', window: 'main', origin: 'app-setup', at: new Date(START).toISOString(), ...over });
const at = (n: number): string => new Date(START + n).toISOString();
const ok = async (): Promise<Response> => jsonResponse({ ok: true });
const down = async (): Promise<Response> => { throw new TypeError('Failed to fetch'); };
const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(ok);
const sent = (): UiError[] => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as UiError);
const queued = (): UiError[] => Object.keys(localStorage).filter((key) => key.startsWith(PREFIX)).sort().map((key) => JSON.parse(localStorage.getItem(key) ?? '') as UiError);
const token = (): string => `ghp_${'a1'.repeat(18)}`; // assembled at runtime: no token in a fixture

beforeEach(() => { fetchMock.mockReset().mockImplementation(ok); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); resetUiErrors(); }); // in this order: the last test stubs localStorage away

test('a report goes out at once, outliving the page, and leaves nothing behind', async () => {
  await reportUiError(error('boom'));
  expect(fetchMock).toHaveBeenCalledWith('/ui-errors', expect.objectContaining({ method: 'POST', keepalive: true }));
  expect(sent()).toEqual([error('boom')]);
  expect(queued()).toEqual([]);
});

test('an unreachable server or a 403 keeps the report; a flush then sends each once, in order', async () => {
  fetchMock.mockImplementation(down);
  await reportUiError(error('first', { at: at(1) }));
  fetchMock.mockImplementation(async () => jsonResponse({ error: 'forbidden' }, 403));
  await reportUiError(error('second', { at: at(2), window: 'detached' }));
  expect(queued().map((e) => e.title)).toEqual(['first', 'second']);
  await flushUiErrors(); // still 403: the first one stops it, and both stay
  expect(queued().map((e) => e.title)).toEqual(['first', 'second']);
  fetchMock.mockReset().mockImplementation(ok);
  await Promise.all([flushUiErrors(), flushUiErrors()]);
  expect(sent().map((e) => [e.title, e.window])).toEqual([['first', 'main'], ['second', 'detached']]);
  expect(queued()).toEqual([]);
});

test('a report that gets through sends what was waiting', async () => {
  fetchMock.mockImplementationOnce(down);
  await reportUiError(error('waiting'));
  await reportUiError(error('through', { at: at(1) }));
  expect(sent().map((e) => e.title)).toEqual(['waiting', 'through', 'waiting']);
  expect(queued()).toEqual([]);
});

test('any other refusal drops the report, since it would be refused again', async () => {
  fetchMock.mockImplementation(async () => jsonResponse({ error: 'body must be a UI error' }, 400));
  await reportUiError(error('bad'));
  expect(queued()).toEqual([]);
});

test('the queue holds 200: the 201st drops the oldest', async () => {
  fetchMock.mockImplementation(down);
  for (let i = 0; i <= 200; i += 1) await reportUiError(error(`n${i}`, { at: at(i) }));
  expect(queued()).toHaveLength(200);
  expect(queued()[0]?.title).toBe('n1');
});

test('an unreadable entry is removed unsent, and the ones behind it still go', async () => {
  localStorage.setItem(`${PREFIX}${at(0)}.a`, '{');
  localStorage.setItem(`${PREFIX}${at(1)}.b`, '5');
  localStorage.setItem(`${PREFIX}${at(2)}.c`, JSON.stringify(error('good')));
  await flushUiErrors();
  expect(sent()).toEqual([error('good')]);
  expect(queued()).toEqual([]);
});

test('a token is masked before it is stored, one across the cut included, and each text is cut to 1000 characters', async () => {
  fetchMock.mockImplementation(down);
  // the raw token spans characters 990 to 1030; masked, 998 characters end with it and two more fit
  await reportUiError(error(`sent with ${token()}`, { description: `${'x'.repeat(989)} ${token()} ${'y'.repeat(100)}` }));
  const [entry] = queued();
  expect(entry?.title).toBe('sent with <token>');
  expect(entry?.description).toHaveLength(1000);
  expect(entry?.description.endsWith(' <token> yy')).toBe(true);
  expect(JSON.stringify(queued())).not.toContain('ghp_');
});

test('neither the wire nor the queue holds a text\'s lines below the first, nor a request\'s third segment', async () => {
  fetchMock.mockImplementation(down);
  await reportUiError(error('setup failed\nPASSWORD=hunter2', { description: 'why\nhunter2', request: { path: '/worktrees/ws/slug/remove', status: 500 } }));
  const safe = error('setup failed', { description: 'why', request: { path: '/worktrees/ws', status: 500 } });
  expect(sent()).toEqual([safe]);
  expect(queued()).toEqual([safe]);
});

test('storage or a fetch that throws never reaches the caller', async () => {
  fetchMock.mockImplementation(() => { throw new Error('no network'); });
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  await expect(reportUiError(error('boom'))).resolves.toBeUndefined();
  setItem.mockRestore();
  vi.stubGlobal('localStorage', undefined);
  await expect(flushUiErrors()).resolves.toBeUndefined();
});
