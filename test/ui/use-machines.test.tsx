import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { t } from '@/i18n';
import { useMachines } from '@/lib/machines';
import { toast } from '@/lib/toast';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

// #1327: the host's WSL facts beside the machines
const LOCAL = { id: 'local', status: 'ready', used: true, lacks: [] };
const distro = (name: string, status = 'ready') => ({ id: `wsl:${name}`, status, used: false, lacks: [] });
let machines: unknown;
let checked: Promise<unknown>;
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(String(input) === '/machines' ? machines : await checked));
beforeEach(() => { fetchMock.mockClear(); vi.mocked(toast.error).mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

const read = async () => {
  const { result } = renderHook(() => useMachines());
  expect(result.current.facts).toBeUndefined();
  await waitFor(() => expect(result.current.machines).toBeDefined());
  return result;
};

test('the facts are the answer\'s wsl and default distro, with the names of the listed distros', async () => {
  machines = { machines: [LOCAL, distro('Ubuntu'), distro('Debian')], wsl: true, defaultDistro: 'Debian' };
  expect((await read()).current.facts).toEqual({ wsl: true, distros: ['Ubuntu', 'Debian'], defaultDistro: 'Debian' });
  machines = { machines: [LOCAL], wsl: false };
  expect((await read()).current.facts).toEqual({ wsl: false, distros: [] });
});

test('no facts off Windows, on a malformed answer or a malformed fact', async () => {
  for (const answer of [{ machines: [LOCAL] }, {}, { machines: [LOCAL], wsl: 'yes' }, { machines: [LOCAL], wsl: true, defaultDistro: 3 }]) {
    machines = answer;
    expect((await read()).current.facts).toBeUndefined();
  }
});

test('a check updates the facts with the list, and a second one of the same distro while it runs asks for nothing', async () => {
  machines = { machines: [LOCAL, distro('Ubuntu', 'not_checked')], wsl: true };
  let answer: (value: unknown) => void = () => {};
  checked = new Promise((resolve) => { answer = resolve; });
  const result = await read();
  let both: Promise<unknown> = Promise.resolve();
  act(() => { both = Promise.all([result.current.check('wsl:Ubuntu'), result.current.check('wsl:Ubuntu')]); });
  answer({ machines: [LOCAL, distro('Ubuntu')], wsl: true, defaultDistro: 'Ubuntu' });
  await act(async () => { await both; });
  expect(fetchMock.mock.calls.filter(([url]) => url === '/tools/check')).toHaveLength(1);
  expect(result.current.facts).toEqual({ wsl: true, distros: ['Ubuntu'], defaultDistro: 'Ubuntu' });
});

test('a malformed answer of a check is a toast and leaves the list and the facts as they were (#1324)', async () => {
  machines = { machines: [LOCAL, distro('Ubuntu', 'not_checked')], wsl: true };
  checked = Promise.resolve({});
  const result = await read();
  const before = result.current;
  await act(() => result.current.check('wsl:Ubuntu'));
  expect(toast.error).toHaveBeenCalledWith(t('settings.workspaces.machineCheckFailed'));
  expect(result.current.machines).toEqual(before.machines);
  expect(result.current.facts).toEqual(before.facts);
});

test('a distro that is stopped when read is marked so with no toast, and another\'s check makes it readable again (#1324)', async () => {
  machines = { machines: [LOCAL, distro('Ubuntu', 'not_checked'), distro('Debian', 'not_checked')], wsl: true };
  const result = await read();
  const statuses = () => result.current.machines?.map((m) => m.status);
  fetchMock.mockImplementationOnce(async () => jsonResponse({ error: 'Ubuntu is stopped', reason: 'stopped' }, 409));
  await act(() => result.current.check('wsl:Ubuntu'));
  expect(statuses()).toEqual(['ready', 'stopped', 'not_checked']);
  expect(toast.error).not.toHaveBeenCalled();
  checked = Promise.resolve({ machines: [LOCAL, distro('Ubuntu', 'not_checked'), distro('Debian')], wsl: true });
  await act(() => result.current.check('wsl:Debian'));
  expect(statuses()).toEqual(['ready', 'not_checked', 'ready']);
});

test('turned off it asks for nothing, and turned on it reads (#1350)', async () => {
  machines = { machines: [LOCAL] };
  const { result, rerender } = renderHook((isOn: boolean) => useMachines(isOn), { initialProps: false });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current.machines).toBeUndefined();
  rerender(true);
  await waitFor(() => expect(result.current.machines).toEqual([LOCAL]));
});
