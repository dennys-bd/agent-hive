// Settings open on the proposal page of the workspace hive (#1411), over routes a test may change as it goes.
import { act, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { t } from '@/i18n';
import { useAskedTarget } from '@/lib/open-workspace';
import { refreshProposals } from '@/lib/proposals';
import type { SettingsView } from '@/lib/settings-sections';
import type { ShownProposal } from '../../src/types';
import { type Answers, serve } from './machines-fixtures';
import { hiveState, KEPT, summaryOf } from './proposal-kit';
import { infoWith, ws } from './settings-info-fixture';

export const INFO = infoWith([ws('hive', 'local'), ws('api', 'local')]);
export const PAGE: SettingsView = { section: 'workspaces', proposal: 'hive' };
export const onCancel = vi.fn();
export const onSaved = vi.fn(async () => undefined);
const Target = () => <output>{useAskedTarget()?.sessionId ?? 'none'}</output>;
const page = (view: SettingsView) => <><Settings info={INFO} state={hiveState([], [KEPT])} view={view} onSaved={onSaved} onCancel={onCancel} /><Target /></>;

/** The two routes of hive's proposal; none: it closed. */
export const answersFor = (shown?: ShownProposal): Answers => ({
  'GET /workspaces/proposals': { body: { workspaces: [shown === undefined ? { workspace: 'hive' } : summaryOf(shown)] } },
  'GET /workspaces/hive/proposal': { body: shown === undefined ? {} : { proposal: shown } },
});

/** put: the proposal as the server has it from now on, and the event that tells of it. show: another view asked for over the open page. */
export async function renderPage(shown: ShownProposal, more: Answers = {}) {
  const answers: Answers = { ...answersFor(shown), ...more };
  const served = serve(answers);
  await act(() => refreshProposals());
  const { rerender, unmount } = render(page(PAGE));
  const put = async (next?: ShownProposal): Promise<void> => {
    Object.assign(answers, answersFor(next));
    await act(() => refreshProposals());
  };
  return { ...served, answers, put, unmount, show: (view: SettingsView) => rerender(page({ ...view })) };
}
/** The same, once the proposal was read. */
export async function openPage(shown: ShownProposal, more: Answers = {}) {
  const opened = await renderPage(shown, more);
  await screen.findByText(t('proposal.closing'));
  return opened;
}
export const box = (name: string): HTMLElement => screen.getByRole('checkbox', { name });
