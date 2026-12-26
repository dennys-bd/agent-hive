import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type { LanguageMachines } from '@/components/settings/language-machines';
import { MachineLines } from '@/components/settings/MachineLines';
import { setLanguage } from '@/i18n';
import { lineKey, type MachineRead } from '@/lib/settings-languages';
import type { InstallState, ServerId } from '../../src/types';
import { machinesOf, readMachine } from './language-machines-fixtures';

beforeEach(() => setLanguage('pt'));

const DONE: InstallState = { state: 'installed', version: '1.2.3' };
const FAILED: InstallState = { state: 'failed', version: '19.1.2', step: 'unzip -q', log: 'disk full' };
const WORKSPACES = [{ name: 'core-api', machine: 'local' }, { name: 'agent-hive', machine: 'wsl:Debian' }, { name: 'site', machine: 'wsl:Debian' }] as const;
const lines = (machines: readonly MachineRead[], rest: Partial<LanguageMachines> = {}, server: ServerId = 'pyright', isOff = false) =>
  <MachineLines server={server} isOff={isOff} machines={machinesOf(machines, { workspaces: WORKSPACES, ...rest })} />;
const line = (at: number) => within(screen.getAllByRole('listitem')[at]);
const names = (at: number) => line(at).queryAllByRole('button').map((b) => b.getAttribute('aria-label'));

test('each machine has its own name, workspaces, state and actions, and an action names its machine', async () => {
  const user = userEvent.setup();
  const act = vi.fn();
  render(lines([readMachine('local'), readMachine('wsl:Debian', { pyright: DONE })], { act }));
  expect(screen.getByRole('list', { name: 'pyright em cada máquina' })).toBeInTheDocument();
  expect(line(0).getByText('Windows')).toBeInTheDocument();
  expect(line(0).getByText('core-api')).toBeInTheDocument();
  expect(line(0).queryByText('WSL')).not.toBeInTheDocument();
  expect(line(0).getByRole('status')).toHaveTextContent('não instalado');
  expect(names(0)).toEqual(['instalar pyright no Windows']);
  expect(line(1).getByText('Debian')).toHaveAttribute('title', 'Debian');
  expect(line(1).getByText('WSL')).toBeInTheDocument();
  expect(line(1).getByText('agent-hive e site')).toBeInTheDocument();
  expect(line(1).getByRole('status')).toHaveTextContent('instalado · v1.2.3');
  expect(names(1)).toEqual(['remover pyright em Debian']);
  await user.click(line(1).getByRole('button'));
  expect(act).toHaveBeenCalledWith({ kind: 'server', id: 'pyright' }, 'remove', 'wsl:Debian');
});

test('a machine that is read, stopped, without Node or out of reach says so, with no action', () => {
  const refused = (reason: string): MachineRead => ({ id: 'wsl:Debian', read: 'refused', reason });
  const cases: [MachineRead, string][] = [
    [{ id: 'wsl:Debian', read: 'reading' }, 'lendo…'], [refused('stopped'), 'distro parada'], [refused('node_missing'), 'distro sem Node 24'], [refused('node_old'), 'distro sem Node 24'],
    [refused('node_downloading'), 'baixando o Node'], [refused('node_needed'), 'distro fora de alcance'], [refused('node_failed'), 'distro fora de alcance'],
    [refused('helper_failed'), 'distro fora de alcance'], [{ id: 'local', read: 'refused', reason: 'unknown' }, '—'],
  ];
  for (const [read, text] of cases) {
    const { unmount } = render(lines([read]));
    expect(line(0).getByRole('status')).toHaveTextContent(text);
    expect(line(0).queryByRole('button')).not.toBeInTheDocument();
    unmount();
  }
});

test('progress and log are under their own line; a missing tool is asked for on its machine', async () => {
  const user = userEvent.setup();
  render(lines([readMachine('local', { clangd: { state: 'installing', percent: 62 } }), readMachine('wsl:Debian', { clangd: FAILED }), readMachine('wsl:Ubuntu', { clangd: { state: 'requires', tool: 'unzip' } })], {}, 'clangd'));
  expect(line(0).getByRole('progressbar', { name: 'progresso de clangd no Windows' })).toHaveAttribute('aria-valuenow', '62');
  expect(line(1).queryByRole('progressbar')).not.toBeInTheDocument();
  expect(names(1)).toEqual(['ver log de clangd em Debian', 'tentar de novo clangd em Debian']);
  await user.click(line(1).getByRole('button', { name: 'ver log de clangd em Debian' }));
  expect(line(1).getByRole('region', { name: 'log de clangd em Debian' })).toHaveTextContent('disk full');
  expect(line(1).getByRole('button', { name: 'esconder log de clangd em Debian' })).toHaveAttribute('aria-expanded', 'true');
  expect(line(2).getByText('instale o unzip em Ubuntu e verifique de novo')).toBeInTheDocument();
});

test('without Git for Windows no npm server installs on Windows, with the reason; remove, the distro and what only unpacks stay', () => {
  const update: InstallState = { ...DONE, latest: '1.3.0' };
  const { unmount } = render(lines([readMachine('local', { pyright: update }), readMachine('wsl:Debian', { pyright: update })], { needsGit: true }));
  expect(line(0).getByRole('button', { name: 'atualizar pyright no Windows' })).toBeDisabled();
  expect(line(0).getByRole('button', { name: 'remover pyright no Windows' })).toBeEnabled();
  expect(line(0).getByText('instalado · v1.2.3 · precisa do Git for Windows')).toBeInTheDocument();
  expect(line(1).getByRole('button', { name: 'atualizar pyright em Debian' })).toBeEnabled();
  unmount();
  for (const [state, second] of [[{ state: 'absent' }, 'precisa do Git for Windows'], [FAILED, 'v19.1.2 · unzip -q · precisa do Git for Windows']] as [InstallState, string][]) {
    const view = render(lines([readMachine('local', { pyright: state })], { needsGit: true }));
    expect(line(0).getAllByRole('button').at(-1)).toBeDisabled();
    expect(line(0).getByText(second)).toBeInTheDocument();
    view.unmount();
  }
  const done = render(lines([readMachine('local', { pyright: DONE })], { needsGit: true }));
  expect(line(0).queryByText(/Git for Windows/)).not.toBeInTheDocument();
  done.unmount();
  render(lines([readMachine('local', { clangd: { state: 'absent' } })], { needsGit: true }, 'clangd')); // tar.exe unpacks it (#1349)
  expect(line(0).getByRole('button', { name: 'instalar clangd no Windows' })).toBeEnabled();
  expect(line(0).queryByText(/Git for Windows/)).not.toBeInTheDocument();
});

test('a system server has nothing to remove, and an off one keeps its version, muted', () => {
  const { unmount } = render(lines([readMachine('local', { dart: DONE })], {}, 'dart'));
  expect(line(0).queryByRole('button')).not.toBeInTheDocument();
  unmount();
  render(lines([readMachine('local', { pyright: DONE })], {}, 'pyright', true));
  expect(line(0).getByText('instalado · v1.2.3')).toHaveClass('text-muted-foreground');
});

test('a recheck keeps its button and its focus, and does nothing more', async () => {
  const user = userEvent.setup();
  const act = vi.fn();
  const needs = [readMachine('local', { pyright: { state: 'requires', tool: 'node' } })];
  const { rerender } = render(lines(needs, { act }));
  await user.click(line(0).getByRole('button', { name: 'verificar de novo pyright no Windows' }));
  rerender(lines(needs, { act, checking: new Set([lineKey('local', 'pyright')]) }));
  const button = line(0).getByRole('button', { name: 'verificar de novo pyright no Windows' });
  expect(line(0).getByRole('status')).toHaveTextContent('verificando…');
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveFocus();
  await user.click(button);
  expect(act).toHaveBeenCalledTimes(1);
});

test('the focus follows a line whose button went, and no other line takes it', async () => {
  const user = userEvent.setup();
  const both = (here: InstallState, there: InstallState) => lines([readMachine('local', { pyright: here }), readMachine('wsl:Debian', { pyright: there })]);
  const ABSENT: InstallState = { state: 'absent' };
  const INSTALLING: InstallState = { state: 'installing' };
  const { rerender } = render(both(ABSENT, ABSENT));
  await user.click(line(0).getByRole('button', { name: 'instalar pyright no Windows' }));
  rerender(both(INSTALLING, ABSENT));
  expect(line(0).getByRole('button', { name: 'cancelar pyright no Windows' })).toHaveFocus();
  rerender(both(INSTALLING, INSTALLING));
  expect(line(0).getByRole('button', { name: 'cancelar pyright no Windows' })).toHaveFocus();
  rerender(both(DONE, INSTALLING));
  expect(line(0).getByRole('button', { name: 'remover pyright no Windows' })).toHaveFocus();
});
