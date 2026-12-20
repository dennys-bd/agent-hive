import { act, renderHook, waitFor } from '@testing-library/react';
import { toast } from '@/lib/toast';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useClickupTeams } from '@/hooks/use-clickup-teams';
import { setLanguage, t } from '@/i18n';
import type { ClickupTeamStatus } from '../../src/types';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

const TEAMS = '/settings/clickup/teams';
const ACME: ClickupTeamStatus = { team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' };
const LOGIN = { token: 'fake-clickup-token-1' };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let listing: () => Response | Promise<Response>;
let written: () => Response;
const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => (init?.method === undefined ? listing() : written()));
const gets = (): number => fetchMock.mock.calls.filter(([, init]) => init?.method === undefined).length;

beforeEach(() => {
  setLanguage('en');
  listing = () => json([ACME]);
  written = () => json([ACME]);
  fetchMock.mockClear();
  vi.mocked(toast.error).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

test('loads the teams once on mount (#1243)', async () => {
  const { result } = renderHook(() => useClickupTeams());
  expect(result.current.teams).toBeUndefined();
  await waitFor(() => expect(result.current.teams).toEqual([ACME]));
  expect(fetchMock).toHaveBeenCalledWith(TEAMS);
  expect(gets()).toBe(1);
});

test('a non-array answer reads as no team; a failed listing shows the generic toast (#1243)', async () => {
  listing = () => json({});
  const first = renderHook(() => useClickupTeams());
  await waitFor(() => expect(first.result.current.teams).toEqual([]));
  listing = () => json({ error: 'boom' }, 500);
  renderHook(() => useClickupTeams());
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('settings.connections.clickup.failed')));
});

test('connect posts the token, with the team on a reconnect, and reloads the teams (#1243)', async () => {
  listing = () => json([]);
  const { result } = renderHook(() => useClickupTeams());
  await waitFor(() => expect(result.current.teams).toEqual([]));
  listing = () => json([ACME]);
  await act(async () => { expect(await result.current.connect(LOGIN)).toBe('connected'); });
  await act(async () => { expect(await result.current.connect({ ...LOGIN, team: '9001' })).toBe('connected'); });
  const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');
  expect(posts.map(([url]) => url)).toEqual([TEAMS, TEAMS]);
  expect(posts.map(([, i]) => JSON.parse(String(i?.body)))).toEqual([LOGIN, { ...LOGIN, team: '9001' }]);
  expect(new Headers(posts[0][1]?.headers).get('x-hive-ui')).toBe('1');
  expect(result.current.teams).toEqual([ACME]);
});

test('a refusal answers its code with no toast and no reload; any other failure answers failed with the toast (#1243)', async () => {
  const { result } = renderHook(() => useClickupTeams());
  await waitFor(() => expect(result.current.teams).toBeDefined());
  for (const code of ['refused', 'no-team', 'unreachable'] as const) {
    written = () => json({ error: code }, 400);
    await act(async () => { expect(await result.current.connect(LOGIN)).toBe(code); });
  }
  expect(toast.error).not.toHaveBeenCalled();
  expect(gets()).toBe(1);
  written = () => json({ error: 'clickup workspaces not saved' }, 500);
  await act(async () => { expect(await result.current.connect(LOGIN)).toBe('failed'); });
  expect(toast.error).toHaveBeenCalledWith(t('settings.connections.clickup.failed'));
});

test('disconnect sends DELETE to the team and reloads; a failed one shows the toast (#1243)', async () => {
  const { result } = renderHook(() => useClickupTeams());
  await waitFor(() => expect(result.current.teams).toEqual([ACME]));
  written = () => new Response(null, { status: 204 });
  listing = () => json([]);
  await act(async () => { await result.current.disconnect('9001'); });
  expect(fetchMock).toHaveBeenCalledWith(`${TEAMS}/9001`, expect.objectContaining({ method: 'DELETE' }));
  expect(result.current.teams).toEqual([]);
  expect(toast.error).not.toHaveBeenCalled();
  written = () => json({ error: 'clickup workspace not removed' }, 500);
  await act(async () => { await result.current.disconnect('9001'); });
  expect(toast.error).toHaveBeenCalledWith(t('settings.connections.clickup.failed'));
});

test('an older listing that answers last never replaces the newer one (#1243)', async () => {
  let answerFirst: (res: Response) => void = () => {};
  listing = () => new Promise<Response>((resolve) => { answerFirst = resolve; });
  const { result } = renderHook(() => useClickupTeams());
  await waitFor(() => expect(gets()).toBe(1));
  listing = () => json([ACME]);
  await act(async () => { await result.current.connect(LOGIN); });
  expect(result.current.teams).toEqual([ACME]);
  await act(async () => { answerFirst(json([])); });
  expect(result.current.teams).toEqual([ACME]);
});
