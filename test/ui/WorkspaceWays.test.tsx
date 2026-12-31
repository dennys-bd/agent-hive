import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PlusMenu } from '@/components/ActivitiesPanel';
import { Home } from '@/components/Home';
import { WorkspaceFoot } from '@/components/WorkspaceWays';
import { setLanguage, t } from '@/i18n';
import { openNewWorkspace } from '@/lib/new-workspace';

vi.mock('@/lib/new-workspace', async (load) => ({ ...(await load<typeof import('@/lib/new-workspace')>()), openNewWorkspace: vi.fn() }));

const WAYS = (): string[] => [t('workspace.addFolder'), t('workspace.newEmpty')];
beforeEach(() => { setLanguage('en'); });
afterEach(() => { vi.mocked(openNewWorkspace).mockClear(); });

test('the + menu and the foot\'s menu offer the folder, then the new workspace (#1400)', async () => {
  const user = userEvent.setup();
  const addWorkspace = vi.fn();
  // both mounted, as the sidebar has them: a menu opened right after another one's tree unmounted swallows its first click in jsdom
  render(
    <>
      <PlusMenu nav={{ newActivity: vi.fn(), addWorkspace }} label="plus" />
      <WorkspaceFoot onAddFolder={addWorkspace} />
    </>,
  );
  for (const [button, n] of [['plus', 1], [t('activities.addWorkspace'), 2]] as const) {
    await user.click(screen.getByRole('button', { name: button }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent).slice(-2)).toEqual(WAYS());
    await user.click(screen.getByRole('menuitem', { name: t('workspace.addFolder') }));
    await user.click(screen.getByRole('button', { name: button }));
    await user.click(await screen.findByRole('menuitem', { name: t('workspace.newEmpty') }));
    expect([addWorkspace.mock.calls.length, vi.mocked(openNewWorkspace).mock.calls.length]).toEqual([n, n]);
  }
});

test('the first-run home has both ways inside the tour\'s mark (#1400)', async () => {
  const user = userEvent.setup();
  const nav = { openActivity: vi.fn(), isLive: () => false, newActivity: vi.fn(), localTerminal: vi.fn(), addWorkspace: vi.fn() };
  const { container } = render(<Home tasks={[]} liveActivities={[]} activityRecords={[]} workers={[]} workspaces={[]} nav={nav} />);
  expect([...container.querySelectorAll('[data-tour="workspace"] button')].map((button) => button.textContent)).toEqual(WAYS());
  await user.click(screen.getByRole('button', { name: t('workspace.newEmpty') }));
  await user.click(screen.getByRole('button', { name: t('workspace.addFolder') }));
  expect([vi.mocked(openNewWorkspace).mock.calls.length, nav.addWorkspace.mock.calls.length]).toEqual([1, 1]);
});

test('the retired labels are gone in both languages (#1400)', async () => {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile('src/ui/i18n.ts', 'utf8');
  for (const key of ['home.noWorkspace.add', 'activities.addWorkspaceMenu', 'settings.workspaces.add']) expect(text).not.toContain(`'${key}':`);
});
