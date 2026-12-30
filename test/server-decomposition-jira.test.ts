import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import express from 'express';
import { HOST_PATHS, fakeMachine } from './fake-machine.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { registerDecompositionRoutes } from '../src/server-decomposition.js';
import { CREATE_PULL_REQUEST, PROJECT_FIELDS, REPOSITORY_BRANCH } from '../src/sources/github-queries.js';
import { worktreePath } from '../src/worktree.js';
import type { BlockerChange, CombConfig, DecompositionPreview, Exec, HiveEvent, Source, SourceConfig, Stage, State, Task, TaskPr, Transition } from '../src/types.js';
import { CLICKUP_ENTRY, fakeGqlJson, fakeLog, GITHUB_ENTRY, goneItem, JIRA_ENTRY, githubOver } from './fakes.js';
import { approvalsOf, readyHosts } from './fixtures/approvals.js';
import { activityIdOf, withWork } from './fixtures/work.js';
import { EXAMPLE } from './fixtures/decomposition.js';
import { flowed, mainFlows } from './fixtures/main-flow.js';
import { until } from './pr-server.js';
import { tempDir } from './temp-dir.js';

// The decomposition's routes with a goal in its own source (#832: Jira; #1260: ClickUp): that source is a fake Source, git and GitHub (the file's
// delivery) are fakes, and every dispatched event is recorded rather than reduced. The GitHub goal's cases stay in server-decomposition.test.ts.

const SLUG = 'hive-abc-1-site';
const SINCE = '2026-11-18T10:00:00.000Z';
const GOAL: Task = {
  item: { itemId: 'tickets:10001', id: 'ABC-1', title: 'Site for XPTO', body: '', url: 'https://acme.example/browse/ABC-1', source: 'tickets' },
  stage: 'goal', boardColumn: 'Goals', auto: true, workspace: 'hive',
};
const PENDING = { decomposition: 'decomposition.md' };
const DOCS_ORIGIN = 'git@github.com:acme/docs.git';
const CHOICE = { source: 'tickets', column: 'To Do' };

function fakeSource() {
  const made: Parameters<NonNullable<Source['create']>>[0][] = [];
  const related: [string, BlockerChange][] = [];
  const comments: string[] = [];
  let n = 100;
  const source: Source = {
    item: goneItem, resolveFields: async () => {}, settingsOptions: async () => [], setColumn: async () => {}, apply: async () => {}, listItems: async () => [],
    createOptions: async () => ({ statuses: ['To Do', 'Goals'], labels: [], issueTypes: [] }),
    createDepth: async () => 2,
    comment: async (_itemId, body) => { comments.push(body); },
    create: async (fields) => {
      n += 1;
      made.push(fields);
      return { itemId: `tickets:${10000 + n}`, ref: { id: `ABC-${n}`, url: `https://acme.example/browse/ABC-${n}` } };
    },
    relate: async (itemId, change) => { related.push([itemId, change]); return { blockers: { blockedBy: [], blocking: [] } }; },
  };
  return { source, made, related, comments };
}

async function routes(t: TestContext, sources: SourceConfig[] = [GITHUB_ENTRY, JIRA_ENTRY], docsOrigin = DOCS_ORIGIN, onApprove: Stage['onApprove'] = ['createTasks'], goal: Task = GOAL, late: { staysLocal?: true; result?: Record<string, unknown>; prs?: TaskPr[] } = {}) {
  const stages: Stage[] = [{ name: 'spec', from: { tickets: ['To Do'] }, prompt: '/hive:spec {url}' }, { name: 'goal', from: { tickets: ['Goals'] }, prompt: '/hive:decomposition {url}', approval: true, onApprove }];
  const transitions: Transition[] = [{ from: 'goal', to: 'spec', when: 'approved' }];
  const repo = await realpath(await tempDir(t, 'hive-832-'));
  const worktree = worktreePath(HOST_PATHS, repo, SLUG);
  await mkdir(worktree, { recursive: true });
  await writeFile(join(worktree, 'decomposition.md'), EXAMPLE);
  let state: State = withWork({ ...initialState(0), signal: 'red', ...flowed(stages, transitions), tasks: [goal] }, goal.item.itemId, { slug: SLUG, approval: { since: SINCE } }, { result: late.result ?? PENDING, prs: late.prs ?? [] });
  const comb: CombConfig = {
    prefix: 'HIVE', workspaces: [{ name: 'hive', path: repo, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }], sources, commands: [],
    flows: mainFlows(stages, transitions),
    hiveSource: false, createIn: 'hive',
  };
  const git: string[][] = [];
  const exec: Exec = async (_file, args) => {
    git.push(args);
    if (args.includes('--show-toplevel')) return { stdout: `${worktree}\n` };
    if (args.includes('check-ignore')) throw Object.assign(new Error('Command failed: git check-ignore'), { code: 1, stderr: '' });
    if (args.includes('--name-only')) return { stdout: 'decomposition.md\0' }; // #1240
    if (args.includes('rev-parse') && args.includes('HEAD')) return { stdout: `${'a'.repeat(40)}\n` };
    if (args.includes('--show-current')) return { stdout: 'hive/abc-1-site\n' };
    if (args.includes('get-url')) return { stdout: `${args[1] === worktree ? docsOrigin : ''}\n` };
    return { stdout: '' };
  };
  const { calls, gql } = fakeGqlJson((query) => {
    if (query === REPOSITORY_BRANCH) return { repository: { id: 'RD', defaultBranchRef: { name: 'trunk' } } };
    if (query === CREATE_PULL_REQUEST) return { createPullRequest: { pullRequest: { number: 300, url: 'https://github.com/acme/docs/pull/300' } } };
    return {};
  });
  const jira = fakeSource();
  const live = new Map<string, Source>([['tickets', jira.source]]);
  const events: HiveEvent[] = [];
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event); state = reduce(state, event).state; return []; };
  const { hosts, merged } = readyHosts();
  const { log, lines } = fakeLog();
  const app = express();
  app.use(express.json());
  registerDecompositionRoutes(app, { requireLive: () => ({ state, runtime: { config: { comb, gitlabHosts: [] }, sources: live } }), dispatch, approvals: approvalsOf(() => state, comb, dispatch, hosts), latest: () => state, githubOn: githubOver(gql), log, machineFor: () => fakeMachine({ exec }), sleep: async () => undefined, gitlabAccess: async () => undefined, docsStayLocal: () => late.staysLocal === true });
  const server = app.listen(0);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/activities/${encodeURIComponent(activityIdOf(goal.item.itemId))}/decomposition`;
  return { lines, url, events, calls, git, jira, merged, state: () => state };
}

const post = (url: string, body: unknown): Promise<Response> => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const stepsOf = (events: HiveEvent[]): string[] => events.map((e) => (e.type === 'decompositionIssue' ? `${e.id}=${e.value}` : e.type));

test('GET on a Jira goal lists only its own source, with its statuses and the suggested column, and counts no root issue (#832)', async (t) => {
  const { url, calls } = await routes(t);
  const read = (await (await fetch(url)).json()) as DecompositionPreview;
  assert.deepEqual([read.sources, read.issues, read.blockers], [[{ name: 'tickets', statuses: ['To Do', 'Goals'], column: 'To Do' }], 6, 3]);
  assert.equal(calls.some((c) => c.query === PROJECT_FIELDS), false, 'no GitHub source is read');
});

test('POST on a Jira goal writes the tree into its source, delivers the file with the Jira words, records done and approves (#832)', async (t) => {
  const { url, events, calls, jira } = await routes(t);
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(stepsOf(events), ['design=10001', '1=10101', '1.1=10102', '1.2=10103', '2=10104', '2.1=10105', '2.2=10106', 'pr=300', 'done=10001', 'approve']);
  assert.deepEqual(jira.made.map((f) => [f.parent, f.column]).slice(0, 2), [['tickets:10001', 'To Do'], ['tickets:10101', 'To Do']]);
  assert.match(jira.made[1]?.body ?? '', /^Design: https:\/\/github\.com\/acme\/docs\/blob\/trunk\/decomposition\.md#1-backend$/m);
  assert.equal(jira.related.length, 3);
  const [pr] = calls.filter((c) => c.query === CREATE_PULL_REQUEST).map((c) => c.variables);
  assert.equal(pr?.title, 'docs: decomposition for ABC-1: Site for XPTO');
});

test('POST on a Jira goal under epics show stamps it an epic with deleteActivity false before the approve (#832)', async (t) => {
  const { url, events } = await routes(t, [{ ...JIRA_ENTRY, epics: 'show' }]);
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.deepEqual(events.slice(-2), [
    { type: 'markEpic', taskId: 'tickets:10001', epic: { follows: 'behind', switchAt: 'fila', deleteActivity: false } },
    { type: 'approve', activityId: activityIdOf('tickets:10001') },
  ]);
});

test('POST on a Jira goal refuses 400 a body naming another source or a column that is not one of its statuses, before any write (#832)', async (t) => {
  const { url, events, jira } = await routes(t);
  for (const body of [{ source: 'board', column: 'Backlog' }, { source: 'tickets', column: 'Done' }, {}]) {
    const res = await post(url, body);
    assert.deepEqual([res.status, await res.json()], [400, { error: 'source precisa ser uma source do GitHub e column uma opção do seu Status' }], JSON.stringify(body));
  }
  assert.deepEqual([events, jira.made, jira.comments], [[], [], []]);
});

test('POST on a Jira goal whose source has no blocking type refuses 409 before any write (#832)', async (t) => {
  const { url, events } = await routes(t, [{ ...JIRA_ENTRY, blockingLinkTypes: [] }]);
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [409, 'the source has no blocking link type: the file\'s "Blocked by" lines cannot be written']);
  assert.deepEqual(events, []);
});

test('POST on a Jira goal whose file sits in a GitLab checkout with no account refuses 409 before any issue is written (#1053)', async (t) => {
  const { url, events, jira } = await routes(t, undefined, 'git@gitlab.com:acme/docs.git');
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [409, { error: 'no GitLab account for gitlab.com: connect one in Settings › Accounts' }]);
  assert.deepEqual([events, jira.made, jira.comments], [[], [], []]);
});

test('a Jira goal in a stage that also merges: its PR joins the task, merges, then the stage ends (#1240)', async (t) => {
  const s = await routes(t, undefined, undefined, ['createTasks', 'merge']);
  assert.equal((await post(s.url, CHOICE)).status, 200);
  await until(async () => s.state().tasks[0]?.stage === 'spec');
  assert.deepEqual([s.merged, stepsOf(s.events).filter((step) => step === 'decompositionPr' || step === 'approve')], [['https://github.com/acme/docs/pull/300'], ['decompositionPr', 'approve']]);
});

// #1260: a ClickUp goal, under the name the fake source answers to
const CLICKUP_GOAL: Task = { ...GOAL, item: { itemId: 'tickets:86a1', id: 'CU-86a1', title: 'Site for XPTO', body: '', url: 'https://app.clickup.com/t/86a1', source: 'tickets' } };
const CLICKUP_TICKETS: SourceConfig = { ...CLICKUP_ENTRY, name: 'tickets' };

test('GET on a ClickUp goal lists only its own source, with its statuses and the suggested column, and counts no root issue (#1260)', async (t) => {
  const { url, calls } = await routes(t, [CLICKUP_TICKETS], undefined, undefined, CLICKUP_GOAL);
  const read = (await (await fetch(url)).json()) as DecompositionPreview;
  assert.deepEqual([read.sources, read.issues, read.blockers], [[{ name: 'tickets', statuses: ['To Do', 'Goals'], column: 'To Do' }], 6, 3]);
  assert.equal(calls.some((c) => c.query === PROJECT_FIELDS), false, 'no GitHub source is read');
});

test('POST on a ClickUp goal writes the tree under its shown id, records each step as its own id, delivers with the ClickUp words, records done and approves (#1260)', async (t) => {
  const { url, events, calls, jira } = await routes(t, [CLICKUP_TICKETS], undefined, undefined, CLICKUP_GOAL);
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(stepsOf(events), ['design=86a1', '1=10101', '1.1=10102', '1.2=10103', '2=10104', '2.1=10105', '2.2=10106', 'pr=300', 'done=86a1', 'approve']);
  assert.equal(jira.made[0]?.parent, 'tickets:86a1');
  assert.match(jira.made[0]?.body ?? '', /^Parent: CU-86a1$/m);
  assert.equal(jira.related.length, 3, 'a ClickUp source always writes its blockers');
  const [pr] = calls.filter((c) => c.query === CREATE_PULL_REQUEST).map((c) => c.variables);
  assert.deepEqual([pr?.title, String(pr?.body).includes('Its tasks are in ClickUp already')], ['docs: decomposition for CU-86a1: Site for XPTO', true]);
});

test('POST on a goal of a source under qualifyId names it by its unqualified key, in the bodies and the PR (#1260)', async (t) => {
  const qualified: Task = { ...GOAL, item: { ...GOAL.item, id: 'TIX-ABC-1' } };
  const { url, calls, jira } = await routes(t, [{ ...JIRA_ENTRY, qualifyId: true, prefix: 'TIX' }], undefined, undefined, qualified);
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.match(jira.made[0]?.body ?? '', /^Parent: ABC-1$/m);
  const [pr] = calls.filter((c) => c.query === CREATE_PULL_REQUEST).map((c) => c.variables);
  assert.equal(pr?.title, 'docs: decomposition for ABC-1: Site for XPTO');
});

test('with docsDelivery none a Jira goal\'s write leaves the file local: no commit, push, PR or Design line (#1352)', async (t) => {
  const s = await routes(t, undefined, undefined, undefined, undefined, { staysLocal: true });
  assert.equal((await post(s.url, CHOICE)).status, 200);
  assert.equal(s.git.some((args) => ['add', 'commit', 'push'].some((word) => args.includes(word))), false);
  assert.equal(s.calls.some((c) => c.query === CREATE_PULL_REQUEST), false);
  assert.deepEqual([s.jira.made.length, s.jira.made.some((f) => /^Design:/m.test(f.body ?? ''))], [6, false]);
});

test('a Jira goal\'s write logs its own source as the target (#1352)', async (t) => {
  const { url, lines } = await routes(t);
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.deepEqual(lines.map((line) => line.replace(/in [\d.]+ s/, 'in T')), [
    'INFO decomposition #ABC-1: write to jira started, steps recorded: 0', 'INFO decomposition #ABC-1: write ended in T, created 6: 10101, 10102, 10103, 10104, 10105, 10106, PR #300',
  ]);
});

test('a press after a Jira goal\'s full write starts the merge, with the file gone too (#1352)', async (t) => {
  const pr = 'https://github.com/acme/docs/pull/300';
  const result = { decomposition: 'nope.md', decompositionIssues: { done: 10001, pr: 300 } };
  const s = await routes(t, undefined, undefined, ['createTasks', 'merge'], undefined, { result, prs: [{ url: pr, state: 'open' }] });
  assert.equal((await post(s.url, { ...CHOICE, heads: { [pr]: 'a'.repeat(40) } })).status, 200);
  await until(async () => s.merged.length > 0);
  assert.deepEqual([s.merged, s.jira.made], [[pr], []]);
});
