import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { useMachines } from '@/lib/machines';
import type { MachinesAnswer, MachineStatus } from '../../src/types';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const LOCAL: MachineStatus = { id: 'local', status: 'ready', used: false, lacks: [] };
const UBUNTU: MachineStatus = { id: 'wsl:Ubuntu', status: 'not_checked', used: false, lacks: [] };
const READ: MachineStatus = { ...UBUNTU, status: 'ready', tools: [{ tool: 'git', available: true }] };
const answer = (...machines: MachineStatus[]): MachinesAnswer => ({ machines, wsl: true, defaultDistro: 'Ubuntu', winget: true });
const HOST = { wsl: true, defaultDistro: 'Ubuntu', winget: true };

let listed: () => Promise<Response>;
let checks: { body: unknown; status?: number }[] = [];
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
  if (String(input) === '/machines') return listed();
  const next = checks.shift();
  if (next === undefined) throw new Error('an unexpected check');
  return jsonResponse(next.body, next.status);
});
const posted = (): unknown[] => fetchMock.mock.calls.filter(([url]) => url === '/tools/check').map(([, init]) => (init?.body === undefined ? undefined : JSON.parse(String(init.body))));

beforeEach(() => {
  setLanguage('en');
  listed = async () => jsonResponse(answer(LOCAL, UBUNTU));
  checks = [];
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function opened() {
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.machines).toBeDefined());
  return result;
}

test('the host\'s facts come with the machines; before the answer and after a failed read there are none (#1343)', async () => {
  const { result } = renderHook(() => useMachines());
  expect([result.current.machines, result.current.host]).toEqual([undefined, {}]);
  await waitFor(() => expect(result.current.host).toEqual(HOST));
  listed = async () => jsonResponse({ error: 'down' }, 500);
  const failed = await opened();
  expect([failed.current.machines, failed.current.host]).toEqual([[LOCAL], {}]);
});

test('a re-check names the distro it is given, and one refused as stopped or gone is asked again with no machine (#1343)', async () => {
  const result = await opened();
  checks = [{ body: answer(LOCAL, READ) }];
  await act(() => result.current.recheck('wsl:Ubuntu'));
  expect(posted()).toEqual([{ machine: 'wsl:Ubuntu' }]);
  expect(result.current.machines).toEqual([LOCAL, READ]);
  for (const status of [409, 404]) {
    fetchMock.mockClear();
    const stopped: MachineStatus = { ...UBUNTU, status: 'stopped' };
    checks = [{ body: { error: 'refused' }, status }, { body: answer(LOCAL, stopped) }];
    await act(() => result.current.recheck('wsl:Ubuntu'));
    expect(posted(), String(status)).toEqual([{ machine: 'wsl:Ubuntu' }, undefined]);
    expect(result.current.machines, String(status)).toEqual([LOCAL, stopped]);
  }
});

test('a re-check that fails rejects and keeps the machines and the host (#1343)', async () => {
  const result = await opened();
  for (const failure of [{ body: { error: 'down' }, status: 500 }, { body: {} }]) {
    checks = [failure];
    await act(() => expect(result.current.recheck()).rejects.toThrow());
    expect([result.current.machines, result.current.host]).toEqual([[LOCAL, UBUNTU], HOST]);
  }
});

test('the first list, answered after a re-check, does not replace what the re-check read (#1343)', async () => {
  let release = (_res: Response): void => undefined;
  listed = () => new Promise((resolve) => { release = resolve; });
  const { result } = renderHook(() => useMachines());
  checks = [{ body: answer(LOCAL, READ) }];
  await act(() => result.current.recheck('wsl:Ubuntu'));
  await act(async () => { release(jsonResponse(answer(LOCAL, UBUNTU))); await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  expect(result.current.machines).toEqual([LOCAL, READ]);
});

test('check still reads one distro, keeps the host and marks one that stopped (#1324, #1343)', async () => {
  const result = await opened();
  checks = [{ body: answer(LOCAL, READ) }];
  await act(() => result.current.check('wsl:Ubuntu'));
  expect([result.current.machines, result.current.host]).toEqual([[LOCAL, READ], HOST]);
  checks = [{ body: { error: 'stopped', reason: 'stopped' }, status: 409 }];
  await act(() => result.current.check('wsl:Ubuntu'));
  expect(result.current.machines?.[1]?.status).toBe('stopped');
});
