import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useClickupScopesStore } from '@/hooks/use-clickup-scopes';

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SPACES = [{ name: 'Produto', path: { space: '701', folders: [] } }, { name: 'Marketing', path: { space: '702', folders: [] } }];
const TREE = [{ name: 'Ideias', path: { space: '701', folders: [], list: '902' } }];

function stub(handler: (url: string) => Response | Promise<Response>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const calls = (fetchMock: ReturnType<typeof vi.fn>, prefix: string): number => fetchMock.mock.calls.filter(([url]) => String(url).startsWith(prefix)).length;

test('a team\'s Spaces are read once, and again after a failure, which shows by team (#1249)', async () => {
  let refuse = true;
  const fetchMock = stub(() => (refuse ? json({ error: 'not-connected' }, 409) : json(SPACES)));
  const { result } = renderHook(() => useClickupScopesStore());
  await act(() => result.current.loadSpaces('9001'));
  expect(result.current.teamErrors['9001']).toEqual({ kind: 'not-connected' });
  refuse = false;
  await act(() => result.current.loadSpaces('9001'));
  await act(() => result.current.loadSpaces('9001'));
  expect(calls(fetchMock, '/settings/clickup/spaces')).toBe(2);
  expect(result.current.spaces['9001']).toEqual(SPACES);
  expect(result.current.teamErrors['9001']).toBeUndefined();
  expect(result.current.reading['9001']).toBe(false);
});

test('loadAll reads only the Spaces not read yet, and a 429 midway keeps what answered (#1249)', async () => {
  const resetsAt = '2026-12-21T14:32:00.000Z';
  const fetchMock = stub((url) => (url.includes('space=702') ? json({ error: 'rate limited', resetsAt }, 429) : json(TREE)));
  const { result } = renderHook(() => useClickupScopesStore());
  await act(() => result.current.loadTree('9001', '701'));
  await act(() => result.current.loadAll('9001', ['701', '702']));
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(['/settings/clickup/tree?team=9001&space=701', '/settings/clickup/tree?team=9001&space=702']);
  expect(result.current.trees['9001:701']).toEqual(TREE);
  expect(result.current.trees['9001:702']).toBeUndefined();
  expect(result.current.teamErrors['9001']).toEqual({ kind: 'rate-limited', resetsAt });
});

test('a row\'s guard reads false once a newer one is taken; its columns and failures land by row (#1249)', () => {
  stub(() => json([]));
  const { result } = renderHook(() => useClickupScopesStore());
  const older = result.current.guard('r1');
  const newer = result.current.guard('r1');
  expect([older(), newer()]).toEqual([false, true]);
  act(() => result.current.failRow('r1', new Error('offline')));
  expect(result.current.rowErrors.r1).toEqual({ kind: 'failed' });
  act(() => result.current.setColumns('r1', [{ name: 'to do', type: 'open' }]));
  expect(result.current.columns.r1).toEqual([{ name: 'to do', type: 'open' }]);
  expect(result.current.rowErrors.r1).toBeUndefined();
  act(() => result.current.failRow('r1', new Error('offline')));
  act(() => result.current.clearRow('r1'));
  expect([result.current.columns.r1, result.current.rowErrors.r1]).toEqual([undefined, undefined]);
});

test('the connected teams are read once (#1249)', async () => {
  const teams = [{ team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' }];
  const fetchMock = stub(() => json(teams));
  const { result } = renderHook(() => useClickupScopesStore());
  await act(() => result.current.loadTeams());
  await act(() => result.current.loadTeams());
  await waitFor(() => expect(result.current.teams).toEqual(teams));
  expect(calls(fetchMock, '/settings/clickup/teams')).toBe(1);
});

test('a fresh read of the teams asks again, as the Connections card may have changed them (#1249)', async () => {
  const fetchMock = stub(() => json([]));
  const { result } = renderHook(() => useClickupScopesStore());
  await act(() => result.current.loadTeams());
  await act(() => result.current.loadTeams(true));
  expect(calls(fetchMock, '/settings/clickup/teams')).toBe(2);
});
