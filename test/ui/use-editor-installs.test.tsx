// .tsx without JSX: vitest.config.ts only picks test/ui/**/*.test.tsx. The toast is mocked so its text is observable without a Toaster.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useDistroInstalls, useEditorInstalls } from '@/hooks/use-editor-installs';
import { toast } from '@/lib/toast';
import { emitEditorInstall } from '@/lib/editor-install-events';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));
afterEach(() => vi.unstubAllGlobals());

const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('an install refused for Git for Windows shows the line with its link button (#1320)', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST'
    ? reply({ error: 'pyright precisa do Git for Windows: https://gitforwindows.org' }, 409)
    : reply({ servers: {}, syntaxes: {} }))));
  const { result } = renderHook(() => useEditorInstalls());
  await waitFor(() => expect(result.current.installs).toBeDefined());
  result.current.act({ kind: 'server', id: 'pyright' }, 'install');
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('pyright precisa do Git for Windows', { action: expect.objectContaining({ label: 'gitforwindows.org' }) }));
});

test('the list follows this computer\'s installs, never a distro\'s (#1346)', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => reply({ servers: { pyright: { state: 'absent' } }, syntaxes: {} })));
  const { result } = renderHook(() => useEditorInstalls());
  await waitFor(() => expect(result.current.installs).toBeDefined());
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: 'wsl:Debian', state: { state: 'installed', version: '1.2.3' } }));
  expect(result.current.installs?.servers.pyright).toEqual({ state: 'absent' });
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: 'local', state: { state: 'installed', version: '1.2.3' } }));
  expect(result.current.installs?.servers.pyright).toEqual({ state: 'installed', version: '1.2.3' });
});

const DISTRO_LIST = '/settings/editor/installs?machine=wsl%3ADebian';

test('a distro\'s servers are read for it, follow its own events alone, and its actions name it (#1347)', async () => {
  const fetched = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => reply({ servers: { pyright: { state: 'absent' } } }));
  vi.stubGlobal('fetch', fetched);
  const { result } = renderHook(() => useDistroInstalls('wsl:Debian'));
  await waitFor(() => expect(result.current.servers).toBeDefined());
  expect(fetched.mock.calls.map(([url]) => url)).toEqual([DISTRO_LIST]);
  for (const machine of ['local', 'wsl:Alpine']) act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine, state: { state: 'installed', version: '9.9.9' } }));
  expect(result.current.servers?.pyright).toEqual({ state: 'absent' });
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: 'wsl:Debian', state: { state: 'installed', version: '1.2.3' } }));
  expect(result.current.servers?.pyright).toEqual({ state: 'installed', version: '1.2.3' });
  result.current.act('pyright', 'remove');
  await waitFor(() => expect(fetched).toHaveBeenLastCalledWith('/settings/editor/installs/server/pyright', expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'remove', machine: 'wsl:Debian' }) })));
});

test('a distro that refuses the read shows its line and has no states (#1347)', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => reply({ error: 'Debian is stopped', code: 'machine_unavailable', machine: 'wsl:Debian', reason: 'stopped' }, 409)));
  const { result } = renderHook(() => useDistroInstalls('wsl:Debian'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Debian is stopped'));
  expect(result.current.servers).toBeUndefined();
});

test('a distro\'s event that comes before the read\'s answer is newer than it, and stays (#1347)', async () => {
  let answer = (_value: Response): void => undefined;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  const { result } = renderHook(() => useDistroInstalls('wsl:Debian'));
  act(() => emitEditorInstall({ kind: 'server', id: 'pyright', machine: 'wsl:Debian', state: { state: 'installed', version: '1.2.3' } }));
  answer(reply({ servers: { pyright: { state: 'installing', percent: 90 }, gopls: { state: 'absent' } } }));
  await waitFor(() => expect(result.current.servers).toEqual({ pyright: { state: 'installed', version: '1.2.3' }, gopls: { state: 'absent' } }));
});
