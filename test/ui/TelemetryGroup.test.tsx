import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { searchEntries, TelemetryGroup } from '@/components/settings/TelemetryGroup';
import { useTelemetry } from '@/hooks/use-telemetry';
import { setLanguage, t, tPlural } from '@/i18n';
import type { TelemetryBlock, TelemetryDelivery, TelemetryEntry, TelemetryInfo, TelemetryStatus } from '../../src/types';

// Settings › app, "telemetry" (#761), over a fake of its routes
const ID = '5f0c7a52-3b1e-4d0a-9c64-8e21b7d4f913';
const OFF: TelemetryStatus = { state: 'disabled', reason: 'user_opt_out' };
const entry = (n: number, delivery: TelemetryDelivery = 'sent'): TelemetryEntry =>
  ({ createdAt: `2026-12-19T12:00:${String(n).padStart(2, '0')}.000Z`, delivery, payload: JSON.stringify({ event: `event.n${n}`, uuid: `uuid-${n}`, properties: { n } }) });

interface Fake { info: TelemetryInfo; entries: TelemetryEntry[]; older?: TelemetryEntry[]; fail?: number; failHistory?: boolean; calls: string[] }
let server: Fake;

function route(path: string, init?: RequestInit): [number, unknown] {
  const method = init?.method ?? 'GET';
  if (method !== 'GET') server.calls.push(`${method} ${String(init?.body ?? '')}`.trim());
  if (path.startsWith('/telemetry/events')) {
    if (server.failHistory) return [500, { error: 'the history was not read' }];
    if (path.includes('before=')) return [200, { entries: server.older }];
    return [200, { entries: server.entries, ...(server.older ? { before: 7 } : {}) }];
  }
  if (method === 'DELETE' && server.fail === undefined) server = { ...server, info: { status: OFF, stored: 0 }, entries: [] };
  if (method === 'PUT') {
    const { enabled } = JSON.parse(String(init?.body)) as { enabled: boolean };
    // a no stops the sending even when it was not saved
    if (server.fail === undefined || !enabled) server = { ...server, info: { ...server.info, status: enabled ? { state: 'enabled' } : OFF, ...(enabled ? { installId: ID } : {}) } };
  }
  return method !== 'GET' && server.fail !== undefined ? [server.fail, { error: 'refused' }] : [200, server.info];
}

function Card() { return <TelemetryGroup telemetry={useTelemetry()} />; }
async function open(over: Partial<Fake> = {}): Promise<ReturnType<typeof userEvent.setup>> {
  server = { info: { status: { state: 'enabled' }, installId: ID, stored: 2 }, entries: [entry(2, 'pending'), entry(1)], calls: [], ...over };
  const user = userEvent.setup();
  render(<Card />);
  await screen.findByRole('region', { name: t('settings.telemetry') });
  await waitFor(() => expect(screen.queryByText(t('settings.telemetry.history.loading'))).toBeNull());
  return user;
}
const toggle = (): HTMLElement => screen.getByRole('switch', { name: t('settings.telemetry.send') });

beforeEach(() => {
  setLanguage('en');
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const [status, body] = route(path, init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

test('a home never asked: unanswered, with no id, nothing to delete and an empty history; the switch turns it on at once (#761)', async () => {
  const user = await open({ info: { status: { state: 'pending' }, stored: 0 }, entries: [] });
  expect(screen.getByText(t('settings.telemetry.pending'))).toBeInTheDocument();
  expect(screen.getByText(t('settings.telemetry.history.empty'))).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: t('settings.telemetry.delete') })).toBeNull();
  await user.click(toggle());
  expect(await screen.findByText(ID)).toBeInTheDocument();
  expect(toggle()).toBeChecked();
  expect(screen.getByText(t('settings.telemetry.on'))).toHaveClass('text-working');
  expect(server.calls).toEqual(['PUT {"enabled":true}']);
});

test('each block disables the switch and says why in its description; the id, the history and the deletion stay (#761)', async () => {
  const texts: Record<TelemetryBlock, string> = {
    do_not_track: 'the variable DO_NOT_TRACK is on', product_disabled: 'the variable AGENT_HIVE_TELEMETRY_DISABLED is on', ci: t('settings.telemetry.block.ci'),
    no_key: t('settings.telemetry.block.noKey'), benchmark_run: t('settings.telemetry.block.benchmark'), store_unavailable: t('settings.telemetry.block.store'),
  };
  for (const [reason, text] of Object.entries(texts) as [TelemetryBlock, string][]) {
    server = { info: { status: { state: 'disabled', reason }, installId: ID, stored: 1 }, entries: [entry(1)], calls: [] };
    const { unmount } = render(<Card />);
    await screen.findByText('event.n1');
    expect(toggle(), reason).toBeDisabled();
    expect(toggle()).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(screen.getByRole('button', { name: t('settings.telemetry.delete') })).toBeEnabled();
    unmount();
  }
});

test('a yes that did not save, one too many, and a no that stopped the sending without saving, each say so (#761)', async () => {
  const user = await open({ info: { status: OFF, stored: 0 }, entries: [], fail: 500 });
  await user.click(toggle());
  expect(await screen.findByRole('alert')).toHaveTextContent(t('settings.telemetry.error.on'));
  server.fail = 429;
  await user.click(toggle());
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(t('settings.telemetry.error.many')));
  server = { ...server, fail: undefined };
  await user.click(toggle());
  await waitFor(() => expect(toggle()).toBeChecked());
  server.fail = 500;
  await user.click(toggle());
  expect(await screen.findByRole('alert')).toHaveTextContent(t('settings.telemetry.error.off'));
  expect(toggle()).not.toBeChecked();
  server.fail = undefined;
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.error.off.retry') }));
  expect(toggle()).toHaveFocus(); // its own button is gone
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(server.calls.at(-1)).toBe('PUT {"enabled":false}');
});

test('a row opens on the event\'s exact JSON and says what a delivery other than sent means; only a rejected one is coloured (#761)', async () => {
  const user = await open({ info: { status: { state: 'enabled' }, installId: ID, stored: 4 }, entries: [entry(4, 'pending'), entry(3, 'unconfirmed'), entry(2, 'rejected'), entry(1)] });
  expect(screen.getByText(tPlural('settings.telemetry.history.count', 4, { n: 4 }))).toBeInTheDocument();
  for (const [n, hint] of [[4, t('settings.telemetry.delivery.pending.hint')], [3, t('settings.telemetry.delivery.unconfirmed.hint')], [2, t('settings.telemetry.delivery.rejected.hint')]] as const) {
    const row = screen.getByRole('button', { name: new RegExp(`event\\.n${n}`) });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(hint)).not.toBeVisible();
    await user.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(hint)).toBeVisible();
  }
  expect(screen.getByText(/"uuid": "uuid-3"/).textContent).toBe(JSON.stringify(JSON.parse(entry(3).payload), undefined, 2));
  expect(screen.getByText(t('settings.telemetry.delivery.rejected'))).toHaveClass('text-destructive');
  expect(screen.getByText(t('settings.telemetry.delivery.sent'))).not.toHaveClass('text-destructive');
});

test('show older appends the next page and goes with the last; a failed read offers another try (#761)', async () => {
  const user = await open({ older: [entry(0)] });
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.history.older') }));
  expect(await screen.findByText('event.n0')).toBeInTheDocument();
  expect(screen.getByText('event.n2')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: t('settings.telemetry.history.older') })).toBeNull();
});

test('a history that cannot be read says so and tries again (#761)', async () => {
  const user = await open({ failHistory: true });
  expect(await screen.findByRole('alert')).toHaveTextContent(t('settings.telemetry.history.failed'));
  server.failHistory = false;
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.history.retry') }));
  expect(await screen.findByText('event.n2')).toBeInTheDocument();
});

test('the deletion hands the id over, stays open on a failure, and leaves the focus on the switch (#761)', async () => {
  const user = await open({ fail: 500 });
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.delete') }));
  const dialog = await screen.findByRole('alertdialog', { name: t('settings.telemetry.delete.title') });
  expect(within(dialog).getByText(ID)).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: t('telemetry.policy') })).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: t('settings.telemetry.delete.confirm') }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(t('settings.telemetry.delete.failed'));
  server.fail = undefined;
  await user.click(within(dialog).getByRole('button', { name: t('settings.telemetry.delete.confirm') }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(screen.queryByText(ID)).toBeNull();
  await waitFor(() => expect(toggle()).toHaveFocus());
});

test('after a deletion under a block the focus goes to the title (#761)', async () => {
  const user = await open({ info: { status: { state: 'disabled', reason: 'ci' }, installId: ID, stored: 1 } });
  vi.mocked(fetch).mockImplementation(async (path, init) => {
    if (init?.method === 'DELETE') server = { ...server, info: { status: { state: 'disabled', reason: 'ci' }, stored: 0 }, entries: [] };
    return Response.json(String(path).startsWith('/telemetry/events') ? { entries: server.entries } : server.info);
  });
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.delete') }));
  await user.click(await screen.findByRole('button', { name: t('settings.telemetry.delete.confirm') }));
  await waitFor(() => expect(screen.getByRole('heading', { name: t('settings.telemetry') })).toHaveFocus());
});

test('copy puts the id on the clipboard and shows a check for a moment (#761)', async () => {
  const user = await open();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.id.copy') }));
  expect(writeText).toHaveBeenCalledWith(ID);
  expect(await screen.findByRole('button', { name: t('settings.telemetry.id.copied') })).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: t('settings.telemetry.id.copy') }, { timeout: 2_500 })).toBeInTheDocument();
});

test('the policy opens in the language of the interface, and the search finds the card, its id and its history (#761)', async () => {
  const opened = vi.fn();
  vi.stubGlobal('open', opened);
  const user = await open();
  await user.click(screen.getByRole('button', { name: t('telemetry.policy') }));
  act(() => setLanguage('pt'));
  await user.click(screen.getByRole('button', { name: 'privacy policy' }));
  expect(opened.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['PRIVACY.md', 'PRIVACY.pt-BR.md']);
  const telemetry = { info: server.info, isUnsaved: false, refresh: vi.fn(), choose: vi.fn(), erase: vi.fn() };
  expect(searchEntries(telemetry).map((e) => e.label)).toEqual(['settings.telemetry', 'settings.telemetry.id', 'settings.telemetry.history']);
  expect(searchEntries({ ...telemetry, info: undefined }).map((e) => e.label)).toEqual(['settings.telemetry', 'settings.telemetry.history']);
});

test('a read that started before an answer and ends after it does not bring the old answer back (#761)', async () => {
  let endRead: (response: Response) => void = () => undefined;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { endRead = resolve; }));
  server = { info: { status: OFF, stored: 0 }, entries: [], calls: [] };
  const { result } = renderHook(() => useTelemetry());
  await act(() => result.current.choose(true));
  await act(async () => endRead(Response.json({ status: OFF, stored: 0 })));
  expect(result.current.info?.status).toEqual({ state: 'enabled' });
});

test('Enter on copy copies the id, on the policy opens it, and neither deletes anything; ⌘ or Ctrl+Enter deletes (#761)', async () => {
  const opened = vi.fn();
  vi.stubGlobal('open', opened);
  const user = await open();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: t('settings.telemetry.delete') }));
  const dialog = within(await screen.findByRole('alertdialog', { name: t('settings.telemetry.delete.title') }));
  act(() => dialog.getByRole('button', { name: t('settings.telemetry.id.copy') }).focus());
  await user.keyboard('{Enter}');
  expect(writeText).toHaveBeenCalledWith(ID);
  act(() => dialog.getByRole('button', { name: t('telemetry.policy') }).focus());
  await user.keyboard('{Enter}');
  expect(opened).toHaveBeenCalledTimes(1);
  expect(server.calls).toEqual([]);
  await user.keyboard('{Control>}{Enter}{/Control}');
  await waitFor(() => expect(server.calls).toEqual(['DELETE']));
});

test('an answer that did not save is unsaved until one is (#761)', async () => {
  server = { info: { status: { state: 'pending' }, stored: 0 }, entries: [], calls: [], fail: 500 };
  const { result } = renderHook(() => useTelemetry());
  await act(() => result.current.choose(false).catch(() => undefined));
  expect([result.current.info?.status, result.current.isUnsaved]).toEqual([OFF, true]);
  server.fail = undefined;
  await act(() => result.current.choose(false));
  expect(result.current.isUnsaved).toBe(false);
});
