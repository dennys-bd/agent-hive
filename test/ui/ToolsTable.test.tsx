import { render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { shownLack, versionOf } from '@/components/tour/tool-rows';
import { ToolsTable } from '@/components/tour/ToolsTable';
import { TourCard } from '@/components/tour/TourCard';
import { setLanguage, t } from '@/i18n';
import { columnsOf, unusedDefault } from '@/lib/machine-facts';
import type { MachineLack, MachineStatus } from '../../src/types';

beforeEach(() => setLanguage('pt'));

const status = (id: string, extra: Partial<MachineStatus> = {}): MachineStatus => ({ id, status: 'ready', used: false, lacks: [], ...extra });
const lack = (what: MachineLack['what'], level: MachineLack['level'] = 'optional', kind: MachineLack['kind'] = 'install'): MachineLack => ({ what, kind, level, url: 'https://example.com' });
// tour.hv.html's step 1 with the tweak sistema at windows, the versions as the CLIs print them
const WINDOWS = status('local', {
  agents: [{ agent: 'claude', available: false }, { agent: 'codex', available: true, version: 'codex-cli 0.98.0' }, { agent: 'copilot', available: false }],
  tools: [{ tool: 'git', available: false }, { tool: 'gh', available: false }, { tool: 'glab', available: false }],
});
const UBUNTU = status('wsl:Ubuntu-24.04', {
  agents: [{ agent: 'claude', available: true, version: '2.1.334 (Claude Code)' }, { agent: 'codex', available: false }, { agent: 'copilot', available: false }],
  tools: [{ tool: 'git', available: true, version: 'git version 2.43.0' }, { tool: 'gh', available: true }, { tool: 'glab', available: false }, { tool: 'node', available: true, version: 'v20.19.0' }],
});
const cells = (): (string | null)[][] => screen.getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent));

test('one column per machine: each version alone, found without one, not found, and the Windows node as the Hive\'s (#1343)', () => {
  render(<ToolsTable machines={[WINDOWS, UBUNTU]} />);
  expect(cells()).toEqual([
    ['', 'Windows', 'Ubuntu-24.04 · WSL'],
    ['claude', 'não encontrado', '2.1.334'], ['codex', '0.98.0', 'não encontrado'], ['copilot', 'não encontrado', 'não encontrado'],
    ['git', 'não encontrado', '2.43.0'], ['gh', 'não encontrado', 'encontrado'], ['glab', 'não encontrado', 'não encontrado'],
    ['node', 'vem com o Hive', '20.19.0'],
  ]);
  expect(within(screen.getByRole('table', { name: t('tour.tools.machines.title') })).getAllByRole('columnheader')).toHaveLength(2);
});

test('a distro that was not read says so in every cell, and checking while it is being read (#1343)', () => {
  const stopped = status('wsl:Ubuntu', { status: 'stopped' });
  const { rerender } = render(<ToolsTable machines={[WINDOWS, stopped]} />);
  expect(new Set(cells().slice(1).map((row) => row[2]))).toEqual(new Set(['não verificada']));
  rerender(<ToolsTable machines={[WINDOWS, stopped]} readingId="wsl:Ubuntu" />);
  expect(new Set(cells().slice(1).map((row) => row[2]))).toEqual(new Set([t('tour.tools.checking')]));
  expect(cells()[1]?.[1]).toBe('não encontrado');
});

test('the columns are the machines workspaces use; with none, Windows and the default distro, the one a check has to name (#1343)', () => {
  const [local, ubuntu, debian] = [status('local'), status('wsl:Ubuntu'), status('wsl:Debian')];
  const all = [local, ubuntu, debian];
  const host = { wsl: true, defaultDistro: 'Debian' };
  expect(columnsOf(all, host)).toEqual([local, debian]);
  expect(unusedDefault(all, host)).toBe('wsl:Debian');
  expect(columnsOf(all, { wsl: true })).toEqual([local]);
  expect(unusedDefault(all, { wsl: true })).toBeUndefined();
  const used = [local, { ...ubuntu, used: true }, debian];
  expect(columnsOf(used, host)).toEqual([used[1]]);
  expect(unusedDefault(used, host)).toBeUndefined();
});

test('the lack shown is the first blocking install, else the first install, never a login (#1343)', () => {
  expect(shownLack(status('local', { lacks: [lack('git'), lack('codex', 'blocking')] }))?.what).toBe('codex');
  expect(shownLack(status('local', { lacks: [lack('claude', 'blocking', 'login'), lack('gh'), lack('glab')] }))?.what).toBe('gh');
  expect(shownLack(status('local'))).toBeUndefined();
});

test('a version is its number, or the text as it came when it holds none (#1343)', () => {
  expect(['git version 2.43.0.windows.1', 'v24.1.0', 'gh version 2.97.0 (2026-11-02)', 'nightly'].map(versionOf)).toEqual(['2.43.0', '24.1.0', '2.97.0', 'nightly']);
});

test('a wide card has its own width; any other keeps 300px (#1343)', () => {
  const card = (isWide?: boolean) => <TourCard label="x" style={{}} title="x" texts={[]} foot={null} isWide={isWide} />;
  const { rerender } = render(card(true));
  expect(screen.getByRole('dialog')).toHaveClass('w-[420px]', 'overflow-y-auto');
  rerender(card());
  expect(screen.getByRole('dialog')).toHaveClass('w-[300px]');
});
