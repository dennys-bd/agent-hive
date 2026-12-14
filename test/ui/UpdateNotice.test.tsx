import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UpdateNotice, useUpdateNotice } from '@/components/UpdateNotice';
import { setLanguage, t } from '@/i18n';
import { toast } from '@/lib/toast';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

// The update notice (#1165): the footer's `available` state and its dismissal, over a fake bridge

const AVAILABLE = { kind: 'available', version: '0.2.0', url: 'https://github.com/acme/hive/releases/tag/v0.2.0', downloadFailed: false };
const DISMISSED_KEY = 'hive.update.dismissed';

function fakeBridge(atLoad: unknown) {
  let listener: ((state: unknown) => void) | undefined;
  const openRelease = vi.fn(() => Promise.resolve());
  const installUpdate = vi.fn(() => Promise.resolve());
  vi.stubGlobal('hive', {
    updateState: vi.fn(() => Promise.resolve(atLoad)),
    onUpdate: vi.fn((callback: (state: unknown) => void) => { listener = callback; return () => undefined; }),
    openRelease,
    installUpdate,
  });
  return { openRelease, installUpdate, send: (state: unknown): void => { act(() => listener?.(state)); } };
}

// The footer's wiring: the hook decides, the component draws
function Notice() {
  const notice = useUpdateNotice();
  return notice.shown === undefined ? null : <UpdateNotice shown={notice.shown} onDismiss={notice.dismiss} />;
}

beforeEach(() => { setLanguage('en'); localStorage.clear(); });
afterEach(() => vi.unstubAllGlobals());

test('renders nothing in a plain browser (#1165)', () => {
  const { container } = render(<Notice />);
  expect(container).toBeEmptyDOMElement();
});

test('renders nothing on none; shows on available and goes when the state turns back to none (#1165)', async () => {
  const bridge = fakeBridge({ kind: 'none' });
  const { container } = render(<Notice />);
  await act(async () => {});
  expect(container).toBeEmptyDOMElement();
  bridge.send(AVAILABLE);
  expect(screen.getByRole('button', { name: new RegExp(t('update.available', { version: '0.2.0' })) })).toBeInTheDocument();
  bridge.send({ kind: 'none' });
  expect(container).toBeEmptyDOMElement();
});

test('available: the button names the version in both languages and opens the release (#1165)', async () => {
  const user = userEvent.setup();
  const bridge = fakeBridge(AVAILABLE);
  render(<Notice />);
  const button = await screen.findByRole('button', { name: 'version 0.2.0 available' });
  expect(button).toHaveAttribute('title', t('update.available.title', { version: '0.2.0' }));
  await user.click(button);
  expect(bridge.openRelease).toHaveBeenCalledTimes(1);
  setLanguage('pt');
  expect(t('update.available', { version: '0.2.0' })).toBe('versão 0.2.0 disponível');
});

test('the x hides the notice and stores the version; the same version stays hidden on the next load (#1165)', async () => {
  const user = userEvent.setup();
  fakeBridge(AVAILABLE);
  const first = render(<Notice />);
  await user.click(await screen.findByRole('button', { name: t('update.dismiss') }));
  expect(first.container).toBeEmptyDOMElement();
  expect(localStorage.getItem(DISMISSED_KEY)).toBe('0.2.0');
  first.unmount();
  fakeBridge(AVAILABLE);
  const second = render(<Notice />);
  await act(async () => {});
  expect(second.container).toBeEmptyDOMElement();
});

test('a different version shows again after a dismissal (#1165)', async () => {
  localStorage.setItem(DISMISSED_KEY, '0.2.0');
  const bridge = fakeBridge({ kind: 'none' });
  render(<Notice />);
  await act(async () => {});
  bridge.send({ ...AVAILABLE, version: '0.3.0' });
  expect(screen.getByRole('button', { name: 'version 0.3.0 available' })).toBeInTheDocument();
});

test('a storage that refuses reads and writes still shows and dismisses for the session (#1165)', async () => {
  const user = userEvent.setup();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  fakeBridge(AVAILABLE);
  const { container } = render(<Notice />);
  await user.click(await screen.findByRole('button', { name: t('update.dismiss') }));
  expect(container).toBeEmptyDOMElement();
  vi.restoreAllMocks();
});

test('a refused open shows the unexpected-error toast, never main\'s raw reason (#1165)', async () => {
  const user = userEvent.setup();
  const bridge = fakeBridge(AVAILABLE);
  bridge.openRelease.mockImplementation(() => Promise.reject('gone'));
  render(<Notice />);
  await user.click(await screen.findByRole('button', { name: 'version 0.2.0 available' }));
  expect(bridge.openRelease).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('update.openFailed')));
});

const URL_2 = 'https://github.com/acme/hive/releases/tag/v0.2.0';

test('downloading: a status naming the version and, once known, the percent; no dismiss (#1166)', async () => {
  const bridge = fakeBridge({ kind: 'downloading', version: '0.2.0', url: URL_2 });
  render(<Notice />);
  expect(await screen.findByRole('status')).toHaveTextContent('downloading 0.2.0');
  expect(screen.getByRole('status')).toHaveAttribute('title', t('update.downloading.title'));
  bridge.send({ kind: 'downloading', version: '0.2.0', url: URL_2, percent: 42 });
  expect(screen.getByRole('status')).toHaveTextContent('downloading 0.2.0 · 42%');
  expect(screen.queryByRole('button', { name: t('update.dismiss') })).not.toBeInTheDocument();
});

test('downloading shows even for a dismissed version (#1166)', async () => {
  localStorage.setItem(DISMISSED_KEY, '0.2.0');
  fakeBridge({ kind: 'downloading', version: '0.2.0', url: URL_2 });
  render(<Notice />);
  expect(await screen.findByRole('status')).toBeInTheDocument();
});

test('ready: one button that installs, no dismiss; a refused install toasts the unexpected error (#1166)', async () => {
  const user = userEvent.setup();
  const bridge = fakeBridge({ kind: 'ready', version: '0.2.0', url: URL_2 });
  render(<Notice />);
  const button = await screen.findByRole('button', { name: 'restart to update · 0.2.0' });
  expect(button).toHaveAttribute('title', t('update.ready.title', { version: '0.2.0' }));
  expect(screen.queryByRole('button', { name: t('update.dismiss') })).not.toBeInTheDocument();
  await user.click(button);
  expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalledWith(t('update.installFailed'));
  vi.mocked(toast.error).mockClear(); // update.openFailed reads the same words, and an earlier test may have called it
  bridge.installUpdate.mockImplementation(() => Promise.reject('stop failed'));
  await user.click(button);
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('update.installFailed')));
});

test('a failed download: the failure\'s words in the destructive colour, the action opens the release, the x dismisses that version (#1166)', async () => {
  const user = userEvent.setup();
  const bridge = fakeBridge({ ...AVAILABLE, downloadFailed: true });
  const { container } = render(<Notice />);
  const button = await screen.findByRole('button', { name: 'download failed · open 0.2.0' });
  expect(button).toHaveAttribute('title', t('update.failed.title', { version: '0.2.0' }));
  expect(screen.getByText(t('update.failed'))).toHaveClass('text-destructive');
  await user.click(button);
  expect(bridge.openRelease).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: t('update.dismiss') }));
  expect(container).toBeEmptyDOMElement();
  expect(localStorage.getItem(DISMISSED_KEY)).toBe('0.2.0');
});

test('the new looks in Portuguese (#1166)', () => {
  setLanguage('pt');
  expect(t('update.downloadingPercent', { version: '0.2.0', percent: 42 })).toBe('baixando 0.2.0 · 42%');
  expect(t('update.ready', { version: '0.2.0' })).toBe('reiniciar para atualizar · 0.2.0');
  expect(`${t('update.failed')} · ${t('update.failed.open', { version: '0.2.0' })}`).toBe('download falhou · abrir 0.2.0');
});
