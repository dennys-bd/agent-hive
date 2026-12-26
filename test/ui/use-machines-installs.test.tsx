import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { emitMachineInstall, emitMachines } from '@/lib/machine-events';
import { useMachines } from '@/lib/machines';
import { toast } from '@/lib/toast';
import { answerOf, LOCAL, type Reply, serve, UBUNTU } from './machines-fixtures';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
beforeEach(() => { vi.mocked(toast.error).mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const JOBS = 'GET /machines/local/installs';
const installs = (state?: unknown): Reply => ({ body: { installs: [{ tool: 'gh', command: 'x', ...(state === undefined ? {} : { state }) }] } });
const WITH_GH = { ...LOCAL, lacks: LOCAL.lacks.filter((l) => l.what !== 'gh') };
function held(): { promise: Promise<Reply>; settle(reply: Reply): void } {
  let settle: (reply: Reply) => void = () => undefined;
  const promise = new Promise<Reply>((resolve) => { settle = resolve; });
  return { promise, settle };
}

test('keeps the host\'s facts and reads the jobs on a Windows (#1340)', async () => {
  serve({ 'GET /machines': { body: answerOf([LOCAL, UBUNTU]) }, [JOBS]: installs({ state: 'failed', exitCode: 1, lines: [] }) });
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.jobs.gh).toEqual({ state: 'failed', exitCode: 1, lines: [] }));
  expect(result.current.host).toEqual({ wsl: true, defaultDistro: 'Ubuntu-24.04', winget: true });
  expect(result.current.machines).toHaveLength(2);
});

test('off Windows the jobs are never asked, and a failed read has no facts', async () => {
  const { asked } = serve({ 'GET /machines': { body: { machines: [LOCAL] } } });
  const first = renderHook(() => useMachines());
  await waitFor(() => expect(first.result.current.machines).toHaveLength(1));
  expect(asked).toEqual(['GET /machines']);
  serve({ 'GET /machines': { status: 500, body: { error: 'x' } } });
  const second = renderHook(() => useMachines());
  await waitFor(() => expect(second.result.current.machines).toHaveLength(1));
  expect(second.result.current.host).toEqual({});
});

test('an event heard before the jobs\' answer wins over it', async () => {
  const jobs = held();
  const { asked } = serve({ 'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: jobs.promise });
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(asked).toContain(JOBS));
  act(() => emitMachineInstall({ machine: 'local', tool: 'gh', state: { state: 'running' } }));
  await act(async () => { jobs.settle(installs({ state: 'cancelled' })); await jobs.promise; });
  expect(result.current.jobs.gh).toEqual({ state: 'running' });
});

test('a job\'s end waits for the list, and both arrive in one render', async () => {
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: installs({ state: 'running' }) };
  serve(answers);
  const seen: string[] = [];
  const { result } = renderHook(() => {
    const read = useMachines();
    seen.push(`${read.jobs.gh?.state ?? 'none'} ${read.machines?.[0]?.lacks.some((l) => l.what === 'gh') ? 'lacking' : 'there'}`);
    return read;
  });
  await waitFor(() => expect(result.current.jobs.gh?.state).toBe('running'));
  answers['GET /machines'] = { body: answerOf([WITH_GH]) };
  act(() => emitMachineInstall({ machine: 'local', tool: 'gh', state: { state: 'done', found: true } }));
  await waitFor(() => expect(result.current.jobs.gh?.state).toBe('done'));
  expect(seen).not.toContain('done lacking');
  expect(seen).not.toContain('running there');
});

test('a job\'s end whose read fails still sets the job and keeps the list', async () => {
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: installs() };
  serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.host.winget).toBe(true));
  answers['GET /machines'] = { status: 500, body: { error: 'x' } };
  act(() => emitMachineInstall({ machine: 'local', tool: 'gh', state: { state: 'cancelled' } }));
  await waitFor(() => expect(result.current.jobs.gh).toEqual({ state: 'cancelled' }));
  expect(result.current.machines).toEqual([LOCAL]);
});

test('a machines event replaces the list at once, and an older read never comes back over it', async () => {
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL, UBUNTU]) }, [JOBS]: installs() };
  serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.machines).toHaveLength(2));
  const slow = held();
  answers['GET /machines'] = slow.promise;
  let reload: Promise<void> = Promise.resolve();
  act(() => { reload = result.current.reload(); });
  answers['GET /machines'] = { body: answerOf([LOCAL, { ...UBUNTU, lacks: [] }]) };
  act(() => emitMachines({ type: 'machines', machine: UBUNTU.id, ...answerOf([LOCAL, { ...UBUNTU, lacks: [] }]) }));
  expect(result.current.machines?.[1]?.lacks).toEqual([]);
  await act(async () => { slow.settle({ body: answerOf([LOCAL, UBUNTU]) }); await reload; });
  expect(result.current.machines?.[1]?.lacks).toEqual([]);
});

test('a machines event read before a winget job ended does not bring its lack back (#1340)', async () => {
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: installs({ state: 'running' }) };
  serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.jobs.gh?.state).toBe('running'));
  answers['GET /machines'] = { body: answerOf([WITH_GH]) };
  act(() => emitMachineInstall({ machine: 'local', tool: 'gh', state: { state: 'done', found: true } }));
  await waitFor(() => expect(result.current.machines).toEqual([WITH_GH]));
  act(() => emitMachines({ type: 'machines', machine: UBUNTU.id, ...answerOf([LOCAL]) }));
  await waitFor(() => expect(result.current.machines).toEqual([WITH_GH]));
});

test('a check of every machine that a newer event overtook reads the list again (#1340)', async () => {
  const slow = held();
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: installs(), 'POST /tools/check': slow.promise };
  serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.machines).toHaveLength(1));
  let check: Promise<void> = Promise.resolve();
  act(() => { check = result.current.recheck(); });
  await act(async () => emitMachines({ type: 'machines', machine: UBUNTU.id, ...answerOf([LOCAL]) })); // read before the check found gh
  answers['GET /machines'] = { body: answerOf([WITH_GH]) };
  await act(async () => { slow.settle({ body: answerOf([WITH_GH]) }); await check; });
  expect(result.current.machines).toEqual([WITH_GH]);
});

test('a recheck that names an unused distro keeps its read when a newer event overtook it (#1340, #1343)', async () => {
  const unread = { id: 'wsl:A', status: 'not_checked', used: false, lacks: [] };
  const read = { ...UBUNTU, id: 'wsl:A', used: false };
  const slow = held();
  serve({ 'GET /machines': { body: answerOf([LOCAL, unread]) }, [JOBS]: installs(), 'POST /tools/check': slow.promise });
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.machines).toHaveLength(2));
  let recheck: Promise<void> = Promise.resolve();
  act(() => { recheck = result.current.recheck('wsl:A'); });
  await act(async () => emitMachines({ type: 'machines', machine: UBUNTU.id, ...answerOf([LOCAL, unread]) }));
  await act(async () => { slow.settle({ body: answerOf([LOCAL, read]) }); await recheck; });
  expect(result.current.machines).toEqual([LOCAL, read]);
});

test('install shows running at once and posts; a refusal is a toast and the jobs are read again', async () => {
  const answers: Parameters<typeof serve>[0] = {
    'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: installs(),
    'POST /machines/local/installs/gh': { status: 409, body: { error: 'Codex is still being installed', code: 'install_running' } },
  };
  const { asked } = serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.host.winget).toBe(true));
  act(() => result.current.install('gh'));
  expect(result.current.jobs.gh).toEqual({ state: 'running' });
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Codex is still being installed'));
  await waitFor(() => expect(result.current.jobs.gh).toBeUndefined());
  expect(asked.filter((route) => route === JOBS)).toHaveLength(2);
});

test('cancel deletes, and answers false when the request fails', async () => {
  const route = 'DELETE /machines/local/installs/gh';
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL]) } };
  const { asked } = serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.machines).toHaveLength(1));
  expect(await result.current.cancel('gh')).toBe(true);
  expect(asked).toContain(route);
  answers[route] = { status: 500, body: { error: 'no' } };
  expect(await result.current.cancel('gh')).toBe(false);
  expect(toast.error).toHaveBeenCalledWith('no');
});

test('a recheck reads every machine and the jobs again; its failure is left to the caller', async () => {
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL]) }, [JOBS]: installs({ state: 'running' }), 'POST /tools/check': { body: answerOf([WITH_GH]) } };
  const { asked, bodies } = serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.jobs.gh?.state).toBe('running'));
  answers[JOBS] = installs({ state: 'done', found: true });
  await act(() => result.current.recheck());
  expect(bodies[asked.indexOf('POST /tools/check')]).toBeUndefined();
  expect(result.current.machines).toEqual([WITH_GH]);
  expect(result.current.jobs.gh).toEqual({ state: 'done', found: true });
  answers['POST /tools/check'] = { status: 500, body: { error: 'the server\'s words' } };
  await act(() => expect(result.current.recheck()).rejects.toThrow());
  expect(toast.error).not.toHaveBeenCalled(); // the caller words it
});

test('two checks of unused distros at once keep both reads, whichever answers first (#1324)', async () => {
  const unread = (id: string) => ({ id, status: 'not_checked', used: false, lacks: [] });
  const read = (id: string) => ({ ...UBUNTU, id, used: false });
  const slow = held();
  const answers: Parameters<typeof serve>[0] = { 'GET /machines': { body: answerOf([LOCAL, unread('wsl:A'), unread('wsl:B')]) }, 'POST /tools/check': slow.promise };
  const { asked } = serve(answers);
  const { result } = renderHook(() => useMachines());
  await waitFor(() => expect(result.current.machines).toHaveLength(3));
  let first: Promise<void> = Promise.resolve();
  act(() => { first = result.current.check('wsl:A'); });
  await waitFor(() => expect(asked).toContain('POST /tools/check'));
  answers['POST /tools/check'] = { body: answerOf([LOCAL, unread('wsl:A'), read('wsl:B')]) };
  await act(() => result.current.check('wsl:B'));
  await act(async () => { slow.settle({ body: answerOf([LOCAL, read('wsl:A'), unread('wsl:B')]) }); await first; });
  expect(result.current.machines?.map((m) => m.status)).toEqual(['ready', 'ready', 'ready']);
});
