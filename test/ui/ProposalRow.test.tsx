import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProposalRow } from '@/components/settings/ProposalRow';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { openOffers, refreshProposals, resetProposals } from '@/lib/proposals';
import { toast } from '@/lib/toast';
import { resetViewState } from '@/lib/view-state';
import type { ProposalSummary, State } from '../../src/types';
import { type Answers, type Reply, serve } from './machines-fixtures';
import { ASKED, hiveState, KEPT, READY, worker } from './proposal-kit';
import { infoWith, ws } from './settings-info-fixture';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// A workspace's row on its card (#1410), by the state of its proposal
const ASK = 'POST /workspaces/hive/proposal/ask';
const openSettings = vi.fn();
const buttons = (): (string | null)[] => screen.queryAllByRole('button').map((button) => button.textContent);
async function show(summary: Partial<ProposalSummary>, state: State = hiveState(), answers: Answers = {}): Promise<{ asked: string[] }> {
  const { asked } = serve({ 'GET /workspaces/proposals': { body: { workspaces: [{ workspace: 'hive', ...summary }] } }, ...answers });
  await act(() => refreshProposals());
  render(<OpenSettingsContext.Provider value={openSettings}><ProposalRow workspace="hive" state={state} /></OpenSettingsContext.Provider>);
  return { asked };
}
beforeEach(() => { setLanguage('en'); });
afterEach(() => { resetProposals(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('each state shows its line and its actions (#1410)', async () => {
  const cases: [Partial<ProposalSummary>, State, string, RegExp, string[]][] = [
    [{}, hiveState(), 'adjust to the repository', /^the agent reads the repository/, ['ask the agent']],
    [{ asked: ASKED }, hiveState([worker()], [KEPT]), 'the agent is reading the repository', /^claude 750fe5b0 · .* ago · the proposal shows here$/, ['open the session']],
    [{ asked: ASKED }, hiveState([worker('waiting')], [KEPT]), 'the agent is waiting for you', /^claude 750fe5b0 · what the repository/, ['open the session']],
    [{ asked: ASKED }, hiveState([], [KEPT]), 'the session ended without a proposal', /resume the session, or ask again/, ['open the session', 'ask the agent']],
    [{ asked: ASKED }, hiveState(), 'the session ended without a proposal', /nothing changed · ask again in a new one$/, ['ask the agent']],
    [{ proposal: READY }, hiveState([], [KEPT]), "agent's proposal · 9 items", /^claude 750fe5b0 · .* ago · nothing changed yet$/, ['review']],
    [{ proposal: { ...READY, left: 1, applied: 3 } }, hiveState([], [KEPT]), "agent's proposal · 1 item", /ago · 3 applied$/, ['review']],
  ];
  for (const [summary, state, title, hint, actions] of cases) {
    await show(summary, state);
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(buttons()).toEqual(actions);
    cleanup(); // the next state renders alone
  }
});

test('nothing shows before the state and the summaries are there, so no ended row flashes (#1410)', async () => {
  serve({});
  const { container } = render(<ProposalRow workspace="hive" state={hiveState()} />);
  expect(container).toBeEmptyDOMElement();
  cleanup();
  serve({ 'GET /workspaces/proposals': { body: { workspaces: [{ workspace: 'hive', asked: ASKED }] } } });
  await act(() => refreshProposals());
  const noState = render(<ProposalRow workspace="hive" />);
  expect(noState.container).toBeEmptyDOMElement();
});

test('review opens the workspace\'s proposal page (#1410)', async () => {
  await show({ proposal: READY });
  await userEvent.setup().click(screen.getByRole('button', { name: 'review' }));
  expect(openSettings).toHaveBeenCalledWith({ section: 'workspaces', proposal: 'hive' });
});

test('an offer asks or is put away; put away it is the quiet row (#1410)', async () => {
  resetViewState({ proposalOffers: ['hive'] });
  await show({});
  expect(screen.getByText('want the agent to adjust this workspace to the repository?')).toBeInTheDocument();
  expect(buttons()).toEqual(['not now', 'ask the agent']);
  await userEvent.setup().click(screen.getByRole('button', { name: 'not now' }));
  expect(screen.getByText('adjust to the repository')).toBeInTheDocument();
  expect(openOffers()).toEqual([]);
});

test('asking posts once, holds its button meanwhile and closes the offer (#1410)', async () => {
  resetViewState({ proposalOffers: ['hive'] });
  let send: (reply: Reply) => void = () => undefined;
  const { asked } = await show({}, hiveState(), { [ASK]: new Promise<Reply>((resolve) => { send = resolve; }) });
  const ask = screen.getByRole('button', { name: 'ask the agent' });
  await userEvent.setup().click(ask);
  expect(ask).toBeDisabled();
  await act(async () => { send({ body: { ok: true, ptyId: 'r1' } }); });
  await waitFor(() => expect(openOffers()).toEqual([]));
  expect(asked.filter((route) => route === ASK)).toHaveLength(1);
  expect(asked.at(-1)).toBe('GET /workspaces/proposals'); // read before the button is back, event or not
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each<[string, Reply, string]>([
  ['a tool that is off', { status: 409, body: { error: 'raw', code: 'mcp_off' } }, 'turn on hive_settings and hive_propose in mcp and protocol to ask the agent'],
  ['an unknown failure', { status: 500, body: { error: 'raw' } }, 'Unexpected error'],
  ['a session that did not open', { body: { ok: true } }, 'the session did not open · the reason is in the error bar, outside Settings'],
])('%s shows on the row in one line, raises no toast and keeps the offer (#1410)', async (_what, reply, line) => {
  resetViewState({ proposalOffers: ['hive'] });
  await show({}, hiveState(), { [ASK]: reply });
  await userEvent.setup().click(screen.getByRole('button', { name: 'ask the agent' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(line);
  expect(toast.error).not.toHaveBeenCalled();
  expect(openOffers()).toEqual(['hive']);
});

test('in Settings each saved card has its row, by its saved name, and an unsaved one has none (#1410)', async () => {
  const user = userEvent.setup();
  serve({ 'GET /workspaces/proposals': { body: { workspaces: [{ workspace: 'hive', proposal: READY }] } } });
  await act(() => refreshProposals());
  render(<Settings info={infoWith([ws('hive', 'local'), ws('api', 'local')])} state={hiveState()} view={{ section: 'workspaces' }} onSaved={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: t('settings.workspaces.addFolder') }));
  await user.type(screen.getByLabelText(`${t('settings.workspaces.name')} 1`), '2');
  const renamed = within(screen.getByRole('region', { name: 'hive2' }));
  expect(renamed.getByRole('button', { name: 'review' })).toBeInTheDocument();
  expect(screen.getAllByText('adjust to the repository')).toHaveLength(1);
  await user.click(renamed.getByRole('button', { name: 'review' }));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('proposal for hive');
});
