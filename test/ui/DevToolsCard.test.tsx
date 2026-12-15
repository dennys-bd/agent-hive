import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DEV_TOOLS_POLL_MS, DevToolsCard, type SupportedDevTools } from '@/components/tour/DevToolsCard';
import { setLanguage, t } from '@/i18n';
import { anyDirty } from '@/lib/editor-models';
import { toast } from '@/lib/toast';

vi.mock('@/lib/editor-models', () => ({ anyDirty: vi.fn(() => false) }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

// The Developer Tools card (#937): its states, for the packaged app and for a terminal
const HIVE = { id: 'com.agenthive.app', name: 'Agent Hive', isHive: true };
const TERMINAL = { id: 'com.example.terminal', name: 'Terminal', isHive: false };
type Known = Exclude<SupportedDevTools, { status: 'unknown' }>;
const info = (status: Known['status'], app: Known['app'] = HIVE): SupportedDevTools => ({ supported: true, status, app, losses: 0 });
const reply = (body: unknown, status: number): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => reply({ ok: true }, 200));
const refresh = vi.fn(async () => undefined);
const card = (props: Partial<Parameters<typeof DevToolsCard>[0]> = {}) => <DevToolsCard info={info('notAllowed')} refresh={refresh} {...props} />;
const button = (key: Parameters<typeof t>[0]) => screen.queryByRole('button', { name: t(key) });

beforeEach(() => { setLanguage('en'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); refresh.mockClear(); vi.mocked(toast.error).mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('not allowed: the reason and the two steps name the app; a terminal is named as where the Hive was started from (#937)', () => {
  const { rerender } = render(card());
  const dialog = screen.getByRole('dialog', { name: t('devTools.title') });
  expect(dialog).toHaveTextContent(t('devTools.why'));
  expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'open settings puts Agent Hive in the list, switched off.',
    'turn on the switch next to Agent Hive. it applies after the app reopens.',
  ]);
  rerender(card({ info: info('notAllowed', TERMINAL) }));
  expect(dialog).toHaveTextContent('open settings puts Terminal, which the Hive was started from, in the list, switched off.');
});

test('open settings posts, then the card waits in its live region, which says how to reopen once the switch is on (#937)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(card());
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  await user.click(screen.getByRole('button', { name: t('devTools.open') }));
  expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([['/dev-tools/open', 'POST']]);
  await waitFor(() => expect(status).toHaveTextContent(t('devTools.waiting', { app: 'Agent Hive' })));
  expect(screen.queryByRole('list')).toBeNull();
  expect(button('devTools.open')).toBeEnabled();
  rerender(card({ info: info('reopen') }));
  expect(screen.getByRole('status')).toBe(status);
  expect(status).toHaveTextContent(t('devTools.reopen.hive', { app: 'Agent Hive' }));
  expect(screen.getByRole('dialog', { name: t('devTools.reopen.title', { app: 'Agent Hive' }) })).toBeInTheDocument();
  expect(button('devTools.open')).toBeNull();
});

test('settings that do not open show a toast in the Hive\'s own words, and the steps stay (#937)', async () => {
  const user = userEvent.setup();
  fetchMock.mockResolvedValueOnce(reply({ error: 'raw words' }, 500));
  render(card());
  await user.click(screen.getByRole('button', { name: t('devTools.open') }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('devTools.open.failed')));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(button('devTools.open')).toBeEnabled();
});

test('reopen: the packaged app restarts itself, and a cancelled restart gives the button back (#937)', async () => {
  const user = userEvent.setup();
  const restartApp = vi.fn(async () => false);
  vi.stubGlobal('hive', { restartApp });
  render(card({ info: info('reopen') }));
  await user.click(screen.getByRole('button', { name: t('devTools.restart') }));
  expect(restartApp).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button('devTools.restart')).toBeEnabled());
  expect(toast.error).not.toHaveBeenCalled();
  restartApp.mockRejectedValueOnce(new Error('raw words'));
  await user.click(screen.getByRole('button', { name: t('devTools.restart') }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('devTools.restart.failed')));
});

test('reopen: unsaved edits, in the editor or where the card is shown, stop the restart before anything closes (#937)', async () => {
  const user = userEvent.setup();
  const restartApp = vi.fn(async () => true);
  vi.stubGlobal('hive', { restartApp });
  vi.mocked(anyDirty).mockReturnValueOnce(true);
  const { rerender } = render(card({ info: info('reopen') }));
  await user.click(screen.getByRole('button', { name: t('devTools.restart') }));
  rerender(card({ info: info('reopen'), hasUnsaved: true }));
  await user.click(screen.getByRole('button', { name: t('devTools.restart') }));
  expect(vi.mocked(toast.error).mock.calls).toEqual([[t('devTools.restart.unsaved')], [t('devTools.restart.unsaved')]]);
  expect(restartApp).not.toHaveBeenCalled();
  rerender(card({ info: info('reopen') }));
  await user.click(screen.getByRole('button', { name: t('devTools.restart') }));
  expect(restartApp).toHaveBeenCalledTimes(1);
});

test('reopen: no restart button in a browser, and a terminal gets the steps with hive stop instead (#937)', () => {
  const { rerender } = render(card({ info: info('reopen') }));
  expect(button('devTools.restart')).toBeNull();
  vi.stubGlobal('hive', { restartApp: vi.fn() });
  rerender(card({ info: info('reopen', TERMINAL) }));
  expect(button('devTools.restart')).toBeNull();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText('hive stop')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(t('devTools.reopen', { app: 'Terminal' }));
});

test('lost: another title and reason; only the packaged app says an update removes the permission (#937)', () => {
  const { rerender } = render(card({ isLost: true }));
  const dialog = screen.getByRole('dialog', { name: t('devTools.lost.title') });
  expect(dialog).toHaveTextContent(t('devTools.lost.hive', { app: 'Agent Hive' }));
  rerender(card({ isLost: true, info: info('notAllowed', TERMINAL) }));
  expect(dialog).toHaveTextContent('Terminal had the permission and no longer does.');
  expect(dialog).not.toHaveTextContent('every update');
});

test('the manual steps open under their link, with Applications only for the packaged app (#937)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(card());
  const link = screen.getByRole('button', { name: t('devTools.manual', { app: 'Agent Hive' }) });
  const steps = document.getElementById(link.getAttribute('aria-controls') ?? '');
  expect([link.getAttribute('aria-expanded'), steps?.hidden]).toEqual(['false', true]);
  await user.click(link);
  expect([link.getAttribute('aria-expanded'), steps?.hidden]).toEqual(['true', false]);
  expect(steps).toHaveTextContent('choose Agent Hive in Applications.');
  expect(screen.getByText('sudo spctl developer-mode enable-terminal')).toBeInTheDocument();
  rerender(card({ info: info('notAllowed', TERMINAL) }));
  expect(steps).toHaveTextContent('choose Terminal.');
});

test('could not check: the card names no app, in both languages (#937)', () => {
  const unknown: SupportedDevTools = { supported: true, status: 'unknown' };
  const { unmount } = render(card({ info: unknown }));
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'open settings puts the app the Hive was started from in the list, switched off.', 'turn on the switch next to it. it applies after the app reopens.',
  ]);
  unmount();
  setLanguage('pt');
  render(card({ info: unknown }));
  expect(screen.getByRole('button', { name: 'o app de onde o Hive foi iniciado não está na lista?' })).toBeInTheDocument();
});

test('the footer: the tour\'s replaces the card\'s; the tip\'s has don\'t show again until the reopen, and the × its own label (#937)', async () => {
  const user = userEvent.setup();
  const onDismiss = vi.fn();
  const onClose = vi.fn();
  const { rerender } = render(card({ onDismiss, close: { label: 'devTools.close', onClose } }));
  await user.click(screen.getByRole('button', { name: t('devTools.dismiss') }));
  await user.click(screen.getByRole('button', { name: t('devTools.close') }));
  expect([onDismiss.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
  rerender(card({ info: info('reopen'), onDismiss }));
  expect(button('devTools.dismiss')).toBeNull();
  rerender(card({ foot: <span>2 of 8</span> }));
  expect(screen.getByText('2 of 8')).toBeInTheDocument();
  expect(button('devTools.open')).toBeInTheDocument();
});

test('the status is asked again every 2 seconds, only while the card is on screen (#937)', () => {
  vi.useFakeTimers();
  const { unmount } = render(card());
  expect(refresh).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(DEV_TOOLS_POLL_MS * 2); });
  expect(refresh).toHaveBeenCalledTimes(2);
  unmount();
  vi.advanceTimersByTime(DEV_TOOLS_POLL_MS * 2);
  expect(refresh).toHaveBeenCalledTimes(2);
});
