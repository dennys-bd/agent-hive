// .tsx without JSX: vitest.config.ts only picks test/ui/**/*.test.tsx. The toast is mocked so its text is observable without a Toaster.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useEditorInstalls } from '@/hooks/use-editor-installs';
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
