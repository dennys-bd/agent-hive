import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MachineBlock } from '@/components/settings/machine-rows';
import { WindowsLackRow } from '@/components/settings/MachineRow';
import { setLanguage } from '@/i18n';
import type { WingetJobs } from '@/lib/machines';
import type { MachineLack } from '../../src/types';
import { lack } from './machines-fixtures';

beforeEach(() => setLanguage('en'));

const BLOCK: MachineBlock = { id: 'local', workspaces: ['core-api'], isDefault: false, versions: [], lacks: [] };
const onInstall = vi.fn();
const onCancel = vi.fn(async () => true);
beforeEach(() => { onInstall.mockClear(); onCancel.mockReset(); onCancel.mockResolvedValue(true); });
const row = (what: MachineLack, jobs: WingetJobs = {}, hasWinget = true) =>
  <ul><WindowsLackRow lack={what} block={BLOCK} hasWinget={hasWinget} jobs={jobs} onInstall={onInstall} onCancel={onCancel} /></ul>;
const GIT = lack('git', 'blocking');
const GH = lack('gh');
const button = (name: string) => screen.queryByRole('button', { name });

test('a blocking lack has the alert, its name, why and both ways to install', async () => {
  render(row(GIT));
  expect(screen.getByRole('listitem')).toHaveTextContent('Git for Windows');
  expect(screen.getByTestId('machine-alert')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'gitforwindows.org' })).toHaveAttribute('href', 'https://gitforwindows.org');
  await userEvent.setup().click(button('install')!);
  expect(onInstall).toHaveBeenCalledWith('git');
});

test('an optional lack has no alert and no link while winget is there', () => {
  render(row(GH));
  expect(screen.queryByTestId('machine-alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(button('install')).toBeEnabled();
});

test('running shows its line and cancel, which takes one press; the focus follows the action', async () => {
  const user = userEvent.setup();
  const { rerender } = render(row(GH));
  await user.click(button('install')!);
  rerender(row(GH, { gh: { state: 'running' } }));
  expect(screen.getByRole('status')).toHaveTextContent('installing through winget…');
  expect(button('install')).not.toBeInTheDocument();
  expect(button('cancel')).toHaveFocus();
  await user.click(button('cancel')!);
  expect(onCancel).toHaveBeenCalledWith('gh');
  expect(button('cancel')).toBeDisabled();
  rerender(row(GH, { gh: { state: 'cancelled' } }));
  expect(button('install')).toHaveFocus();
});

test('a cancel that failed can be pressed again', async () => {
  onCancel.mockResolvedValue(false);
  render(row(GH, { gh: { state: 'running' } }));
  await userEvent.setup().click(button('cancel')!);
  expect(button('cancel')).toBeEnabled();
});

test('another tool\'s job disables install', () => {
  render(row(GH, { codex: { state: 'running' } }));
  expect(button('install')).toBeDisabled();
});

test.each<[string, WingetJobs, string]>([
  ['failed', { gh: { state: 'failed', exitCode: 5, lines: ['secret detail'] } }, 'winget stopped before it finished'],
  ['done and not found', { gh: { state: 'done', found: false } }, 'winget finished, but the Hive does not find gh'],
])('%s says so, with try again and the site, and no output', async (_name, jobs, text) => {
  render(row(GH, jobs));
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent(`${text} · try again, or install from the site`);
  expect(alert).not.toHaveTextContent('secret detail');
  expect(screen.getByRole('link', { name: 'site' })).toHaveAttribute('href', 'https://example.com/gh');
  await userEvent.setup().click(button('try again')!);
  expect(onInstall).toHaveBeenCalledWith('gh');
});

test('with no winget only the link is there, whatever the last job said', () => {
  const { rerender } = render(row(GH, { gh: { state: 'failed', exitCode: 1, lines: [] } }, false));
  expect(screen.getByRole('link', { name: 'install page' })).toHaveAttribute('href', 'https://example.com/gh');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  rerender(row(GIT, {}, false));
  expect(screen.getByRole('link', { name: 'gitforwindows.org' })).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
