// .tsx without JSX: vitest.config.ts only picks test/ui/**/*.test.tsx. The toast is mocked so its text is observable without a Toaster.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useEditorInstalls } from '@/hooks/use-editor-installs';
import { emitEditorInstall } from '@/lib/editor-install-events';
import { emitMachines } from '@/lib/machine-events';
import { lineKey } from '@/lib/settings-languages';
import { toast } from '@/lib/toast';
import type { InstallState, MachineId } from '../../src/types';
import { type Answers, answerOf, LOCAL, type Reply, serve } from './machines-fixtures';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));
beforeEach(() => { vi.mocked(toast.error).mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const HERE = 'GET /settings/editor/installs';
const DEBIAN = `${HERE}?machine=wsl%3ADebian`;
const PYRIGHT = 'POST /settings/editor/installs/server/pyright';
const target = { kind: 'server', id: 'pyright' } as const;
const DONE: InstallState = { state: 'installed', version: '1.2.3' };
const ABSENT: InstallState = { state: 'absent' };
const STOPPED: Reply = { status: 409, body: { error: 'Debian está parada', code: 'machine_unavailable', reason: 'stopped' } };
const has = (state: InstallState): Reply => ({ body: { servers: { pyright: state } } });
const here = (state: InstallState): Reply => ({ body: { servers: { pyright: state }, syntaxes: { 'vscode.go': DONE } } });

const open = (answers: Answers, machines: MachineId[] = ['local', 'wsl:Debian']) => {
  const served = serve(answers);
  const { result, rerender } = renderHook((ids: MachineId[]) => useEditorInstalls(ids), { initialProps: machines });
  const machine = (id: MachineId) => result.current.installs.machines.find((m) => m.id === id);
  const until = (id: MachineId, read: string) => waitFor(() => expect(machine(id)?.read).toBe(read));
  return { ...served, result, rerender, machine, until };
};

test('an install refused for Git for Windows shows the line with its link button (#1320)', async () => {
  const { result, until, bodies } = open({ [HERE]: here(ABSENT), [PYRIGHT]: { status: 409, body: { error: 'pyright precisa do Git for Windows: https://gitforwindows.org' } } }, ['local']);
  await until('local', 'read');
  act(() => result.current.act(target, 'install'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('pyright precisa do Git for Windows', { action: expect.objectContaining({ label: 'gitforwindows.org' }) }));
  expect(bodies.at(-1)).toEqual({ action: 'install' });
  expect(result.current.installs.machines[0]?.read).toBe('read');
});

test('each machine is read on its own, and an event changes its own machine (#1350)', async () => {
  const { result, asked, machine, until } = open({ [HERE]: here(ABSENT), [DEBIAN]: has(DONE) });
  expect(result.current.installs.machines.map((m) => m.read)).toEqual(['reading', 'reading']);
  await until('local', 'read');
  await until('wsl:Debian', 'read');
  expect(asked).toEqual([HERE, DEBIAN]);
  expect(machine('wsl:Debian')).toEqual({ id: 'wsl:Debian', read: 'read', servers: { pyright: DONE } });
  act(() => emitEditorInstall({ ...target, machine: 'wsl:Debian', state: { state: 'installing' } }));
  expect(machine('wsl:Debian')).toEqual({ id: 'wsl:Debian', read: 'read', servers: { pyright: { state: 'installing' } } });
  expect(machine('local')).toEqual({ id: 'local', read: 'read', servers: { pyright: ABSENT } });
});

test('a distro alone has its own servers and the host\'s syntax packages, with local not listed (#1350)', async () => {
  const { result, until } = open({ [HERE]: here(ABSENT), [DEBIAN]: has(DONE) }, ['wsl:Debian']);
  await until('wsl:Debian', 'read');
  await waitFor(() => expect(result.current.installs.syntaxes).toEqual({ 'vscode.go': DONE }));
  expect(result.current.installs.machines.map((m) => m.id)).toEqual(['wsl:Debian']);
});

test('a distro that cannot be read keeps the reason, with no toast; local\'s failure is the toast (#1350)', async () => {
  const cases: [Reply, string][] = [
    [STOPPED, 'stopped'], [{ status: 409, body: { error: 'x', reason: 'node_missing' } }, 'node_missing'],
    [{ status: 404, body: { error: 'x' } }, 'distro_missing'], [{ status: 500, body: { error: 'x' } }, 'unknown'],
  ];
  for (const [reply, reason] of cases) {
    const { machine, until } = open({ [HERE]: here(ABSENT), [DEBIAN]: reply });
    await until('wsl:Debian', 'refused');
    expect(machine('wsl:Debian')).toEqual({ id: 'wsl:Debian', read: 'refused', reason });
  }
  expect(toast.error).not.toHaveBeenCalled();
  await open({ [HERE]: { status: 500, body: { error: 'disk' } } }, ['local']).until('local', 'refused');
  expect(toast.error).toHaveBeenCalledWith('disk');
});

test('an event heard while its machine is read is applied over the answer (#1350)', async () => {
  let answer: (reply: Reply) => void = () => undefined;
  const { machine, until } = open({ [HERE]: here(ABSENT), [DEBIAN]: new Promise<Reply>((resolve) => { answer = resolve; }) });
  await until('local', 'read');
  act(() => emitEditorInstall({ ...target, machine: 'wsl:Debian', state: DONE }));
  answer(has({ state: 'installing' }));
  await until('wsl:Debian', 'read');
  expect(machine('wsl:Debian')).toEqual({ id: 'wsl:Debian', read: 'read', servers: { pyright: DONE } });
});

test('an older answer that arrives last is dropped (#1350)', async () => {
  let old: (reply: Reply) => void = () => undefined;
  const answers: Answers = { [HERE]: new Promise<Reply>((resolve) => { old = resolve; }), [DEBIAN]: has(DONE) };
  const { machine, until, rerender } = open(answers, ['local']);
  answers[HERE] = here(DONE);
  rerender(['local', 'wsl:Debian']);
  await until('local', 'read');
  await act(async () => { old(here(ABSENT)); await Promise.resolve(); });
  await until('wsl:Debian', 'read');
  expect(machine('local')).toEqual({ id: 'local', read: 'read', servers: { pyright: DONE } });
});

test('an action names its distro; one refused as stopped makes the machine unread, another refusal only says so (#1350)', async () => {
  const answers: Answers = { [HERE]: here(ABSENT), [DEBIAN]: has(ABSENT), [PYRIGHT]: { status: 409, body: { error: 'pyright is already installing' } } };
  const { result, machine, until, bodies } = open(answers);
  await until('wsl:Debian', 'read');
  act(() => result.current.act(target, 'install', 'wsl:Debian'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(bodies.at(-1)).toEqual({ action: 'install', machine: 'wsl:Debian' });
  expect(machine('wsl:Debian')?.read).toBe('read');
  answers[PYRIGHT] = STOPPED;
  act(() => result.current.act(target, 'install', 'wsl:Debian'));
  await until('wsl:Debian', 'refused');
  expect(machine('wsl:Debian')).toEqual({ id: 'wsl:Debian', read: 'refused', reason: 'stopped' });
});

test('a recheck marks its line until the request settles, well or badly (#1350)', async () => {
  const answers: Answers = { [HERE]: here(ABSENT), [DEBIAN]: has({ state: 'requires', tool: 'node' }) };
  const { result, until } = open(answers);
  await until('wsl:Debian', 'read');
  for (const reply of [{ body: ABSENT }, { status: 500, body: { error: 'x' } }] satisfies Reply[]) {
    let settle: (value: Reply) => void = () => undefined;
    answers[PYRIGHT] = new Promise<Reply>((resolve) => { settle = resolve; });
    act(() => result.current.act(target, 'recheck', 'wsl:Debian'));
    expect([...result.current.checking]).toEqual([lineKey('wsl:Debian', 'pyright')]);
    settle(reply);
    await waitFor(() => expect(result.current.checking.size).toBe(0));
  }
});

test('check reads a refused distro again, its reason kept meanwhile; a machines event does it for its own distro only (#1350)', async () => {
  const answers: Answers = { [HERE]: here(ABSENT), [DEBIAN]: STOPPED };
  const { result, asked, machine, until } = open(answers);
  await until('wsl:Debian', 'refused');
  act(() => result.current.check('wsl:Debian'));
  expect(machine('wsl:Debian')).toEqual({ id: 'wsl:Debian', read: 'reading', was: 'stopped' });
  await until('wsl:Debian', 'refused');
  answers[DEBIAN] = has(DONE);
  const before = asked.length;
  act(() => emitMachines({ ...answerOf([LOCAL]), type: 'machines', machine: 'wsl:Ubuntu-24.04' }));
  expect(asked).toHaveLength(before);
  act(() => emitMachines({ ...answerOf([LOCAL]), type: 'machines', machine: 'wsl:Debian' }));
  await until('wsl:Debian', 'read');
  act(() => emitMachines({ ...answerOf([LOCAL]), type: 'machines', machine: 'wsl:Debian' }));
  expect(asked.slice(before)).toEqual([DEBIAN]);
});
