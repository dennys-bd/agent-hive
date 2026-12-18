import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Dashboard } from '@/components/Dashboard';
import type { SourcesNav } from '@/components/FlowSources';
import { resetRepositories } from '@/hooks/use-repositories';
import { setLanguage } from '@/i18n';
import { resetViewState } from '@/lib/view-state';
import type { IssuePage as Issue, PrData, ProjectView, RepoIssues, RepoPrs, RepoSummary, SourceConfig, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { FakeWebSocket, resetFakes } from './xterm-fakes';
import { flowed } from '../fixtures/main-flow.js';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@/hooks/use-comments', () => ({ useComments: () => ({ kind: 'unsupported' }) }));
vi.mock('@/hooks/use-task-files', () => ({ useTaskFiles: () => [] }));

const SOURCE: SourceConfig = { name: 'roadmap', qualifyId: false, type: 'github', owner: 'acme', number: 6, filter: [], taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] }, epics: 'show', epicFollows: 'aheadThenBehind', epicDeleteActivity: false, switchAt: 'fila' };
const NAV: SourcesNav = { sources: [SOURCE], auth: 'cli' };
const SITE: RepoSummary = { host: 'github.com', repository: 'acme/site', url: 'https://github.com/acme/site', workspace: 'hive', openPrs: 2, openIssues: 3, closedIssues: 1, canPush: true, issuesEnabled: true, lastActivity: '2026-10-05T09:00:00Z', syncedAt: '2026-10-05T09:00:00Z' };
const OPEN: RepoIssues = {
  state: 'open', total: 1, truncated: false, syncedAt: '2026-10-05T09:00:00Z',
  issues: [{ number: 12, title: 'Issue 12', url: 'https://github.com/acme/site/issues/12', labels: [], assignees: [], updatedAt: '2026-10-05T09:00:00Z', pullRequests: [] }],
};
const PRS: RepoPrs = {
  counts: { open: 2, merged: 0, closed: 0 }, truncated: false, canPush: true, syncedAt: '2026-10-05T09:00:00Z',
  rows: [{ url: 'https://github.com/acme/site/pull/7', number: 7, title: 'Fix the pager', state: 'open', isDraft: false, mergeState: 'clean', updatedAt: '2026-10-05T09:00:00Z' }],
};
const PR_CHANGES = { head: 'f'.repeat(40), files: [], threads: [], truncated: false, reviewRequests: [] };
const PR_PAGE: PrData = {
  url: 'https://github.com/acme/site/pull/7', id: 'PR_7', number: 7, title: 'Fix the pager', state: 'open', isDraft: false, mergeState: 'clean', head: 'f'.repeat(40),
  methods: ['squash'], viewer: 'ana', body: 'Fixes the pager.', author: 'bia', createdAt: '2026-10-05T09:00:00Z',
  updatedAt: '2026-10-05T09:00:00Z', headRef: 'fix-pager', baseRef: 'main', commits: 1, additions: 3, deletions: 1, approvals: 0, reviews: [], comments: [], canEdit: true, canPush: true, headOwner: 'acme', baseOwner: 'acme', reviewRequests: [], closes: [],
};
const PR_8: PrData = { ...PR_PAGE, url: 'https://github.com/acme/site/pull/8', id: 'PR_8', number: 8, title: 'Second slice' };
const PAGE: Issue = { ...OPEN.issues[0], title: 'Pager breaks', repository: 'acme/site', body: 'b', author: 'bia', createdAt: '2026-10-01T09:00:00Z', comments: [], commentCount: 0, pullRequests: [{ number: 7, url: 'https://github.com/acme/site/pull/7', state: 'open' }] };
const VIEW: ProjectView = {
  statuses: [{ name: 'Ready', stage: 'dev' }], fields: [], builtins: { status: 0, labels: 1, assignees: 1 }, truncated: false,
  items: [
    { itemId: 'roadmap:PVTI_12', id: '12', title: 'Pager breaks', body: '', url: PAGE.url, repository: 'acme/site', labels: [], assignees: [], fields: {}, pullRequests: [] },
    { itemId: 'roadmap:PVTI_5', id: '5', title: 'Elsewhere', body: '', url: 'https://github.com/acme/else/issues/5', repository: 'acme/else', labels: [], assignees: [], fields: {}, pullRequests: [] },
  ],
};
const state: State = {
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed([{ name: 'dev', from: { roadmap: ['Ready'] }, prompt: 'x' }], []), tasks: [], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {},
  activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {},
  deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
};
const jsonRes = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// What each GET answers, by its path; anything else { ok: true }. Later tasks add entries
const ANSWERS: Record<string, unknown> = {
  '/repositories': [SITE], '/repositories/github.com/acme%2Fsite/issues?state=open': OPEN, '/repositories/github.com/acme%2Fsite/pulls?state=open': PRS, '/repositories/github.com/acme%2Fsite/issues/12': PAGE, '/sources/roadmap/project': VIEW,
  '/repositories/github.com/acme%2Fsite/pulls/7': PR_PAGE, '/repositories/github.com/acme%2Fsite/pulls/7/changes': PR_CHANGES, '/repositories/github.com/acme%2Fsite/pulls/7/review': { reviewed: [], drafts: [] },
  '/repositories/github.com/acme%2Fsite/pulls/8': PR_8, '/repositories/github.com/acme%2Fsite/pulls/8/changes': PR_CHANGES, '/repositories/github.com/acme%2Fsite/pulls/8/review': { reviewed: [], drafts: [] },
};
// #1062: acme/site on gitlab.com beside acme/site on github.com, older, so its sidebar row is second; its list and its MR's reads
const LAB: RepoSummary = { ...SITE, host: 'gitlab.com', url: 'https://gitlab.com/acme/site', openPrs: 1, issuesEnabled: false, lastActivity: '2026-10-04T09:00:00Z' };
const MR_PAGE: PrData = { ...PR_PAGE, url: 'https://gitlab.com/acme/site/-/merge_requests/3', id: 'MR_3', number: 3, title: 'Fix the lab pager' };
const LAB_ANSWERS: Record<string, unknown> = {
  ...ANSWERS, '/repositories': [SITE, LAB],
  '/repositories/gitlab.com/acme%2Fsite/pulls?state=open': { ...PRS, counts: { open: 1, merged: 0, closed: 0 }, rows: [{ ...PRS.rows[0], url: MR_PAGE.url, number: 3, title: 'Fix the lab pager' }] },
  '/repositories/gitlab.com/acme%2Fsite/pulls/3': MR_PAGE, '/repositories/gitlab.com/acme%2Fsite/pulls/3/changes': PR_CHANGES,
  '/repositories/gitlab.com/acme%2Fsite/pulls/3/review': { reviewed: [], drafts: [] },
};
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => jsonRes(Object.hasOwn(ANSWERS, String(input)) ? ANSWERS[String(input)] : { ok: true }));

beforeEach(() => {
  setLanguage('pt');
  resetFakes();
  resetRepositories();
  resetViewState();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => vi.unstubAllGlobals());

const showFlow = (): void => { fireEvent.click(screen.getByRole('button', { name: 'tarefas' })); }; // the window opens on Atividades (#746)
const automation = () => within(screen.getByRole('region', { name: 'Tarefas' }));
const main = () => within(screen.getByRole('main'));
const bar = () => within(document.querySelector<HTMLElement>('[data-header-column="center"]')!); // the flow's bar, in the window header (#295)

test('picking a repository clears the source pick, and picking a source clears the repository (#757)', async () => {
  const user = userEvent.setup();
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(automation().getByRole('button', { name: /^roadmap/ }));
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  expect(automation().getByRole('button', { name: /^site/ })).toHaveAttribute('aria-pressed', 'true');
  expect(automation().getByRole('button', { name: /^roadmap/ })).toHaveAttribute('aria-pressed', 'false');
  await user.click(automation().getByRole('button', { name: /^roadmap/ }));
  expect(automation().getByRole('button', { name: /^site/ })).toHaveAttribute('aria-pressed', 'false');
  expect(automation().getByRole('button', { name: /^roadmap/ })).toHaveAttribute('aria-pressed', 'true');
});

test('a picked repository takes the center with its header on the PRs tab and its open PRs; issues shows its open issues; picking the flow row shows the flowchart again (#757, #758, #572)', async () => {
  const user = userEvent.setup();
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  expect(await main().findByText('Fix the pager')).toBeInTheDocument();
  expect(bar().getByRole('tab', { name: 'PRs 2' })).toHaveAttribute('aria-selected', 'true');
  expect(bar().getByText('workspace hive')).toBeInTheDocument();
  await user.click(bar().getByRole('tab', { name: 'issues 3' }));
  expect(await main().findByText('Issue 12')).toBeInTheDocument();
  expect(bar().getByRole('tab', { name: 'issues 3' })).toHaveAttribute('aria-selected', 'true');
  await user.click(automation().getByRole('button', { name: /^main/ }));
  expect(main().queryByText('Issue 12')).not.toBeInTheDocument();
  expect(bar().getByText('todas as sources')).toBeInTheDocument();
});

test('a repository\'s row opens the issue page under the repository header; its issues tab returns to the list (#757)', async () => {
  const user = userEvent.setup();
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  await user.click(await bar().findByRole('tab', { name: 'issues 3' }));
  await user.click(await main().findByText('Issue 12'));
  expect(await main().findByRole('heading', { name: 'Pager breaks' })).toBeInTheDocument();
  expect(main().getByText('acme/site · hive')).toBeInTheDocument();
  await user.click(bar().getByRole('tab', { name: 'issues 3' }));
  expect(await main().findByText('Issue 12')).toBeInTheDocument();
  expect(main().queryByRole('heading', { name: 'Pager breaks' })).not.toBeInTheDocument();
});

test('a native view row opens the issue page under the source header when the Hive lists its repository, else GitHub; voltar returns to the table (#757, #571)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await automation().findByRole('button', { name: /^site/ }); // the repositories are read
  await user.click(automation().getByRole('button', { name: /^roadmap/ }));
  await user.click(await main().findByText('Elsewhere'));
  expect(open).toHaveBeenCalledWith('https://github.com/acme/else/issues/5', '_blank', 'noreferrer');
  await user.click(main().getByText('Pager breaks'));
  expect(await main().findByRole('heading', { name: 'Pager breaks' })).toBeInTheDocument();
  expect(main().getByText('roadmap · hive')).toBeInTheDocument();
  expect(bar().getByText('github project · acme')).toBeInTheDocument();
  await user.click(bar().getByRole('button', { name: 'voltar' }));
  expect(await main().findByText('2 itens · 0 tarefas')).toBeInTheDocument();
  open.mockRestore();
});

test('a native view row of a task whose repository the Hive does not list goes to the task, not to GitHub (#757)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const onSelect = vi.fn();
  const task = { item: { ...VIEW.items[1], source: 'roadmap' }, stage: 'dev', boardColumn: 'Ready', auto: true } as State['tasks'][number];
  render(<Dashboard state={{ ...state, tasks: [task] }} locale="pt-BR" tick={0} sources={NAV} onSelect={onSelect} />);
  showFlow();
  await automation().findByRole('button', { name: /^site/ });
  await user.click(automation().getByRole('button', { name: /^roadmap/ }));
  await user.click(await main().findByText('Elsewhere'));
  await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith({ taskId: 'roadmap:PVTI_5' }));
  expect(open).not.toHaveBeenCalled();
  open.mockRestore();
});

test('a PR row opens its page under the PRs tab; the PRs tab returns to the list (#758)', async () => {
  const user = userEvent.setup();
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  await user.click(await main().findByText('Fix the pager'));
  expect(await main().findByRole('heading', { name: 'Fix the pager' })).toBeInTheDocument();
  expect(main().getByRole('tab', { name: 'conversa 0' })).toHaveAttribute('aria-selected', 'true');
  expect(bar().getByRole('tab', { name: 'PRs 2' })).toHaveAttribute('aria-selected', 'true');
  await user.click(bar().getByRole('tab', { name: 'PRs 2' }));
  expect(await main().findByText('Fix the pager')).toBeInTheDocument();
  expect(main().queryByRole('heading', { name: 'Fix the pager' })).not.toBeInTheDocument();
});

test('a stack part of a listed repository opens its page; one of a repository the Hive does not list opens GitHub (#758)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const task = { item: { itemId: 'roadmap:PVTI_12', id: '12', title: 'Pager breaks', body: '', url: PAGE.url, source: 'roadmap' }, stage: 'dev', boardColumn: 'Ready', auto: true } as State['tasks'][number];
  const prs = [
    { url: PR_PAGE.url, state: 'open' as const, slice: { k: 1, type: 'stacked' as const } },
    { url: PR_8.url, state: 'open' as const, slice: { k: 2, type: 'stacked' as const } },
    { url: 'https://github.com/acme/else/pull/3', state: 'open' as const },
  ];
  const stacked: State = { ...state, tasks: [task], activityRecords: [{ id: 'r12', taskIds: ['roadmap:PVTI_12'], sessions: [], prs }] };
  render(<Dashboard state={stacked} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  await user.click(await main().findByText('Fix the pager'));
  await user.click(await main().findByRole('button', { name: '#3 else' }));
  expect(open).toHaveBeenCalledWith('https://github.com/acme/else/pull/3', '_blank', 'noreferrer');
  await user.click(main().getByRole('button', { name: '2/2 #8 aberto' }));
  expect(await main().findByRole('heading', { name: 'Second slice' })).toBeInTheDocument();
  open.mockRestore();
});

test('an issue page\'s abrir PR › opens the PR\'s page under the PRs tab (#758)', async () => {
  const user = userEvent.setup();
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  await user.click(bar().getByRole('tab', { name: 'issues 3' }));
  await user.click(await main().findByText('Issue 12'));
  await user.click(await main().findByRole('button', { name: 'abrir PR ›' }));
  expect(await main().findByRole('heading', { name: 'Fix the pager' })).toBeInTheDocument();
  expect(bar().getByRole('tab', { name: 'PRs 2' })).toHaveAttribute('aria-selected', 'true');
});

test('GitHub in the repository header opens what the center shows: the PR list, a PR, its files, the issue list, an issue (#352)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const opensOnGithub = async (url: string): Promise<void> => {
    await user.click(bar().getByRole('button', { name: 'GitHub' }));
    expect(open).toHaveBeenLastCalledWith(url, '_blank', 'noreferrer');
  };
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await user.click(await automation().findByRole('button', { name: /^site/ }));
  await user.click(await main().findByText('Fix the pager'));
  await main().findByRole('heading', { name: 'Fix the pager' });
  await opensOnGithub('https://github.com/acme/site/pull/7');
  await user.click(main().getByRole('tab', { name: 'arquivos 0' }));
  await opensOnGithub('https://github.com/acme/site/pull/7/files');
  await user.click(bar().getByRole('tab', { name: 'PRs 2' }));
  await main().findByText('Fix the pager');
  await opensOnGithub('https://github.com/acme/site/pulls');
  await user.click(bar().getByRole('tab', { name: 'issues 3' }));
  await user.click(await main().findByText('Issue 12'));
  await main().findByRole('heading', { name: 'Pager breaks' });
  await opensOnGithub('https://github.com/acme/site/issues/12');
  await user.click(bar().getByRole('tab', { name: 'issues 3' }));
  await main().findByText('Issue 12');
  await opensOnGithub('https://github.com/acme/site/issues');
  open.mockRestore();
});

test('a native view\'s issue page shows GitHub in its source header; the flow and the native table show none (#352)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  await automation().findByRole('button', { name: /^site/ }); // the repositories are read
  expect(bar().queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
  await user.click(automation().getByRole('button', { name: /^roadmap/ }));
  await main().findByText('Pager breaks');
  expect(bar().queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
  await user.click(main().getByText('Pager breaks'));
  await main().findByRole('heading', { name: 'Pager breaks' });
  await user.click(bar().getByRole('button', { name: 'GitHub' }));
  expect(open).toHaveBeenLastCalledWith('https://github.com/acme/site/issues/12', '_blank', 'noreferrer');
  open.mockRestore();
});

test('one path on github.com and gitlab.com is two rows; the GitLab one reads its own list, shows its PRs tab alone, links out to /-/merge_requests and its row opens the MR\'s page (#1062)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => jsonRes(Object.hasOwn(LAB_ANSWERS, String(input)) ? LAB_ANSWERS[String(input)] : { ok: true })));
  render(<Dashboard state={state} locale="pt-BR" tick={0} sources={NAV} onSelect={() => {}} />);
  showFlow();
  const rows = await automation().findAllByRole('button', { name: /^site/ });
  expect(rows).toHaveLength(2);
  await user.click(rows[1]);
  expect(await main().findByText('Fix the lab pager')).toBeInTheDocument();
  expect(bar().getByRole('tab', { name: 'PRs 1' })).toHaveAttribute('aria-selected', 'true');
  expect(bar().queryByRole('tab', { name: /^issues/ })).not.toBeInTheDocument();
  await user.click(bar().getByRole('button', { name: 'GitLab' }));
  expect(open).toHaveBeenLastCalledWith('https://gitlab.com/acme/site/-/merge_requests', '_blank', 'noreferrer');
  await user.click(main().getByText('Fix the lab pager'));
  expect(await main().findByRole('heading', { name: 'Fix the lab pager' })).toBeInTheDocument();
  await user.click(bar().getByRole('button', { name: 'GitLab' }));
  expect(open).toHaveBeenLastCalledWith(MR_PAGE.url, '_blank', 'noreferrer');
  await user.click((await automation().findAllByRole('button', { name: /^site/ }))[0]);
  expect(await main().findByText('Fix the pager')).toBeInTheDocument();
  expect(bar().getByRole('tab', { name: 'issues 3' })).toBeInTheDocument();
  open.mockRestore();
});
