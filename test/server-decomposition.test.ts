import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, realpath, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import express from 'express';
import { MachineError, type Machine } from '../src/machine.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { registerApprovalRoutes } from '../src/server-approval.js';
import { registerDecompositionRoutes } from '../src/server-decomposition.js';
import type { TaskRouteDeps } from '../src/server-tasks.js';
import { ADD_PROJECT_ITEM, CREATE_ISSUE, CREATE_PULL_REQUEST, ISSUE_ID, PROJECT_FIELDS, REPOSITORY_BRANCH } from '../src/sources/github-queries.js';
import { worktreePath } from '../src/worktree.js';
import type { CombConfig, DecompositionPreview, Exec, HiveEvent, SourceConfig, Stage, State, Task, TaskPr, Transition } from '../src/types.js';
import { HOST_PATHS, fakeMachine } from './fake-machine.js';
import { fakeGqlJson, fakeLog, GITHUB_ENTRY, githubOver } from './fakes.js';
import type { GitlabAccess } from '../src/gitlab/merge-requests.js';
import { fakeGitlabApi } from './fake-gitlab.js';
import { approvalsOf, readyHosts } from './fixtures/approvals.js';
import { activityIdOf, withWork } from './fixtures/work.js';
import { EXAMPLE } from './fixtures/decomposition.js';
import { until } from './pr-server.js';
import { tempDir } from './temp-dir.js';
import { flowed, mainFlows } from './fixtures/main-flow.js';
import { NO_POSIX_FAULTS } from './posix-only.js';

// The decomposition's routes (#865) alone over a saved state: the goal's worktree holds decomposition.md, GitHub is a fake, and every
// dispatched event is recorded rather than reduced.

const SLUG = 'hive-7-site';
const SINCE = '2026-10-09T10:00:00.000Z';
const GOAL: Task = {
  item: { itemId: 'board:I7', id: '7', title: 'Site for XPTO', body: '', url: 'https://github.com/acme/site/issues/7', source: 'board' },
  stage: 'goal', boardColumn: 'Goals', auto: true, workspace: 'hive',
};
const LOCAL: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Site for XPTO', body: '', url: '' }, stage: 'goal', boardColumn: '', auto: true, created: true, workspace: 'hive' };
const FIELDS = { repositoryOwner: { projectV2: { id: 'PV1', field: { id: 'F1', options: [{ id: 'o1', name: 'Backlog' }, { id: 'o2', name: 'Goals' }] } } } };
const PENDING = { decomposition: 'decomposition.md' };
const STAGES: Stage[] = [{ name: 'spec', from: { board: ['Backlog'] }, prompt: '/hive:spec {url}' }, { name: 'goal', from: { board: ['Goals'] }, prompt: '/hive:decomposition {url}', approval: true, onApprove: ['createTasks'] }];
const APPROVED: Transition[] = [{ from: 'goal', to: 'spec', when: 'approved' }];
// #936: the worktree's checkout answers a separate docs repository, so the links and the PR go there while the issues go to acme/site
const DOCS_ORIGIN = 'git@github.com:acme/docs.git';

interface Setup {
  task?: Task; result?: Record<string, unknown>; awaiting?: boolean; text?: string; origin?: string; fail?: string; sources?: SourceConfig[];
  machine?: Machine; dirty?: boolean; pushFails?: string; noCheckout?: boolean; ignored?: boolean; branch?: string; onDefault?: boolean; merges?: true; hostFails?: true; prs?: TaskPr[]; // #1240 // #936: the file's checkout as git answers it
  docsOrigin?: string; gitlab?: GitlabAccess; // #1053: the file's checkout's origin, and the GitLab accounts
  alsoCode?: true; // #1240: the branch carries code beside the decomposition
  staysLocal?: true; // #1352: the workspace's docsDelivery is none
  onApprove?: Stage['onApprove']; // #1352: the goal's stage's, over merges
  waitsCi?: true; // #1240: the goal's stage is a wait on approval and ci, its ci still to pass
  onDistro?: true; // #1329
}

async function routes(t: TestContext, setup: Setup = {}) {
  const repo = await realpath(await tempDir(t, 'hive-865-'));
  const worktree = worktreePath(HOST_PATHS, repo, SLUG);
  await mkdir(worktree, { recursive: true });
  await writeFile(join(worktree, 'decomposition.md'), setup.text ?? EXAMPLE);
  await writeFile(join(repo, 'outside.md'), EXAMPLE);
  const task = setup.task ?? GOAL;
  const work = { slug: SLUG, ...(setup.waitsCi === true ? { wait: { stage: 'goal', since: SINCE, passed: [] } } : {}), ...(setup.awaiting === false ? {} : { approval: { since: SINCE } }) };
  const onApprove = setup.onApprove ?? (setup.merges === true ? ['createTasks' as const, 'merge' as const] : undefined);
  const stages = STAGES.map((s) => (s.name === 'goal' && onApprove !== undefined ? { ...s, onApprove } : s));
  const inWait: Stage[] = stages.map((s) => (s.name === 'goal' ? { name: 'goal', from: s.from, action: 'wait', conditions: ['approval', 'ci'], onApprove: s.onApprove } : s));
  let state: State = withWork({ ...initialState(0), signal: 'red', ...flowed(setup.waitsCi === true ? inWait : stages, APPROVED), tasks: [task] }, task.item.itemId, work, { result: setup.result ?? PENDING, prs: setup.prs ?? [] });
  const comb: CombConfig = {
    prefix: 'HIVE', workspaces: [{ name: 'hive', path: repo, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }], sources: setup.sources ?? [GITHUB_ENTRY], commands: [],
    flows: mainFlows(STAGES, APPROVED),
    hiveSource: false, createIn: 'hive', // #783: the GitHub target alone; the hive target is server-decomposition-hive.test.ts
  };
  const events: HiveEvent[] = [];
  const git: string[][] = [];
  const asked: string[] = []; // the machine of every gh client the routes bound (#1329)
  const exec: Exec = async (_file, args) => {
    git.push(args);
    if (setup.pushFails !== undefined && args.includes('push')) throw Object.assign(new Error('Command failed: git push'), { stderr: `${setup.pushFails}\n` });
    if (args.includes('--show-toplevel')) {
      if (setup.noCheckout === true) throw Object.assign(new Error('Command failed: git rev-parse'), { stderr: 'fatal: not a git repository\n' });
      return { stdout: `${worktree}\n` };
    }
    if (args.includes('check-ignore')) {
      if (setup.ignored === true) return { stdout: '' };
      throw Object.assign(new Error('Command failed: git check-ignore'), { code: 1, stderr: '' });
    }
    if (setup.onDefault === true && (args.includes('hash-object') || args.includes('--verify'))) return { stdout: 'b1\n' }; // #1240: the default branch holds the file
    if (args.includes('--show-current')) return { stdout: `${setup.branch ?? 'hive/7-site'}\n` };
    if (args.includes('--name-only')) return { stdout: ['decomposition.md', ...(setup.alsoCode === true ? ['src/a.ts'] : [])].map((name) => `${name}\0`).join('') }; // #1240: what the branch changes
    if (args.includes('rev-parse') && args.includes('HEAD')) return { stdout: `${'a'.repeat(40)}\n` };
    if (args.includes('--porcelain')) return { stdout: setup.dirty === true ? ' M decomposition.md\n' : '' };
    if (args.includes('get-url')) return { stdout: `${args[1] === worktree ? setup.docsOrigin ?? DOCS_ORIGIN : setup.origin ?? ''}\n` };
    return { stdout: '' };
  };
  let number = 100;
  const { calls, gql } = fakeGqlJson((query, variables) => {
    if (setup.fail !== undefined && query === CREATE_ISSUE && number === 101) throw new Error(setup.fail);
    if (query === PROJECT_FIELDS) return FIELDS;
    if (query === REPOSITORY_BRANCH) return variables.name === 'docs' ? { repository: { id: 'RD', defaultBranchRef: { name: 'trunk' } } } : { repository: { id: 'R1', defaultBranchRef: { name: 'main' } } };
    if (query === ISSUE_ID) return { repository: { issue: { id: `I${String(variables.number)}` } } };
    if (query === CREATE_ISSUE) {
      number += 1;
      return { createIssue: { issue: { id: `I${number}`, number } } };
    }
    if (query === ADD_PROJECT_ITEM) return { addProjectV2ItemById: { item: { id: 'PI' } } };
    if (query === CREATE_PULL_REQUEST) return { createPullRequest: { pullRequest: { number: 300, url: 'https://github.com/acme/docs/pull/300' } } };
    return {};
  });
  const app = express();
  app.use(express.json());
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event); state = reduce(state, event).state; return []; };
  const { hosts, merged } = readyHosts();
  const { log, lines } = fakeLog();
  const approvals = approvalsOf(() => state, comb, dispatch, setup.hostFails === true ? undefined : hosts, log);
  registerDecompositionRoutes(app, { requireLive: () => ({ state, runtime: { config: { comb, gitlabHosts: [] }, sources: new Map() } }), dispatch, approvals, latest: () => state, githubOn: (machine) => { asked.push(machine); return githubOver(gql)(machine); }, log, machineFor: () => setup.machine ?? fakeMachine({ exec, ...(setup.onDistro === true ? { id: 'wsl:X' } : {}) }), sleep: async () => undefined, gitlabAccess: setup.gitlab ?? (async () => undefined), docsStayLocal: () => setup.staysLocal === true });
  registerApprovalRoutes(app, { requireLive: (() => ({ state, runtime: { config: { comb } } })) as unknown as TaskRouteDeps['requireLive'], dispatch, approvals });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/activities/${encodeURIComponent(activityIdOf(task.item.itemId))}`;
  return { url: `${base}/decomposition`, base, state: () => state, merged, events, calls, app, worktree, git, lines, asked };
}

const post = (url: string, body: unknown): Promise<Response> => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const CHOICE = { source: 'board', column: 'Backlog' };
const stepsOf = (events: HiveEvent[]): string[] => events.map((e) => (e.type === 'decompositionIssue' ? `${e.id}=${e.value}` : e.type));

test('GET answers what the dialog shows: the counts, the suggestions, the goal\'s repository and each GitHub source with its Status options and suggested column (#865)', async (t) => {
  const { url } = await routes(t);
  const res = await fetch(url);
  assert.equal(res.status, 200);
  const expected: DecompositionPreview = {
    title: 'Site for XPTO', issues: 6, blockers: 3, suggestions: 1, problems: [], warnings: [], repository: 'acme/site',
    delivery: { repository: 'acme/docs', branch: 'hive/7-site', path: 'decomposition.md' },
    sources: [{ name: 'board', statuses: ['Backlog', 'Goals'], column: 'Backlog' }],
  };
  assert.deepEqual(await res.json(), expected);
});

test('GET reads the file wherever the result points, outside the worktree too (a docsRepo elsewhere), and answers 404 for a file that is not there (#865, #936)', async (t) => {
  const outside = await routes(t, { result: { decomposition: '../../../outside.md' } });
  const read = await fetch(outside.url);
  assert.deepEqual([read.status, ((await read.json()) as DecompositionPreview).title], [200, 'Site for XPTO']);
  const missing = await routes(t, { result: { decomposition: 'nope.md' } });
  assert.deepEqual((await fetch(missing.url)).status, 404);
});

test('GET on a local goal counts its root issue, and reports a workspace with no GitHub origin by leaving the repository out (#865)', async (t) => {
  const none = await routes(t, { task: LOCAL });
  const read = (await (await fetch(none.url)).json()) as DecompositionPreview;
  assert.deepEqual([read.issues, 'repository' in read], [7, false]);
  const origin = await routes(t, { task: LOCAL, origin: 'git@github.com:acme/hive.git' });
  assert.equal(((await (await fetch(origin.url)).json()) as DecompositionPreview).repository, 'acme/hive');
});

test('GET lists the problems with their lines and no title (#865)', async (t) => {
  const { url } = await routes(t, { text: ['# G', '## 1 A', '### Scope', 'In: a.', '## 2 B', '### Scope', 'In: b.', '### Acceptance criteria', '- it works'].join('\n') });
  const read = (await (await fetch(url)).json()) as DecompositionPreview;
  assert.deepEqual([read.problems, read.issues, 'title' in read], [[{ line: 2, message: 'a leaf needs "### Acceptance criteria"' }], 0, false]);
});

test('GET lists the overlap warnings, and the file stays writable (#936)', async (t) => {
  // 2.1 and 2.2 are not ordered: 2.1 waits for 1.2, 2.2 for nothing but 2's blocker, which holds neither
  const text = EXAMPLE.replace('Blocked by: 1.2', 'Touches: src/contact.ts\nBlocked by: 1.2')
    .replace('In: the landing page. Out: the contact form.', 'In: the landing page. Out: the contact form.\nTouches: src/');
  const { url } = await routes(t, { text });
  const read = (await (await fetch(url)).json()) as DecompositionPreview;
  assert.deepEqual([read.problems, read.warnings], [[], [{ line: 70, message: '"src" is touched by "2.1", "2.2", and no "Blocked by:" orders some of them' }]]);
});

test('POST refuses 409 on a task not awaiting approval, and on a file with problems, before asking GitHub anything (#865)', async (t) => {
  const idle = await routes(t, { awaiting: false });
  const refused = await post(idle.url, CHOICE);
  assert.deepEqual([refused.status, await refused.json()], [409, { error: 'tarefa não aguarda aprovação' }]);
  const broken = await routes(t, { text: ['# G', '## 1 A', '### Scope', 'In: a.'].join('\n') });
  const problems = await post(broken.url, CHOICE);
  assert.deepEqual([problems.status, await problems.json()], [409, { error: 'decomposition.md tem problemas: corrija antes de criar as issues' }]);
  assert.deepEqual([idle.calls.length, broken.calls.length, idle.events, broken.events], [0, 0, [], []]);
});

test('POST refuses 400 a source that is no GitHub source and a column that is no Status option of it (#865)', async (t) => {
  const { url, events } = await routes(t);
  for (const body of [{ source: 'other', column: 'Backlog' }, { source: 'board', column: 'Done' }, {}]) {
    const res = await post(url, body);
    assert.deepEqual([res.status, await res.json()], [400, { error: 'source precisa ser uma source do GitHub e column uma opção do seu Status' }], JSON.stringify(body));
  }
  assert.deepEqual(events, []);
});

test('POST on a GitHub goal records each step as it is done, then approves the stage straight through the reducer (#865)', async (t) => {
  const { url, events, calls } = await routes(t);
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(stepsOf(events), ['design=7', '1=101', '1.1=102', '1.2=103', '2=104', '2.1=105', '2.2=106', 'pr=300', 'done=7', 'markEpic', 'approve']);
  assert.deepEqual(events.at(-1), { type: 'approve', activityId: activityIdOf('board:I7') });
  const bodies = calls.filter((c) => c.query === CREATE_ISSUE).map((c) => String(c.variables.body));
  assert.match(bodies[0], /^Parent: #7$/m);
  assert.match(bodies[2], /^Design: https:\/\/github\.com\/acme\/docs\/blob\/trunk\/decomposition\.md#1-backend$/m, 'the file\'s repository, its default branch, the path in its checkout');
  assert.deepEqual(calls.filter((c) => c.query === CREATE_ISSUE).map((c) => c.variables.repositoryId), Array<string>(6).fill('R1'), 'the issues stay in the goal\'s repository');
});

test('POST on a local goal writes its root issue first and ends with closeTask (#865)', async (t) => {
  const { url, events } = await routes(t, { task: LOCAL, origin: 'git@github.com:acme/hive.git' });
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.deepEqual(stepsOf(events), ['root=101', '1=102', '1.1=103', '1.2=104', '2=105', '2.1=106', '2.2=107', 'pr=300', 'done=101', 'closeTask']);
  const local = await routes(t, { task: LOCAL });
  const refused = await post(local.url, CHOICE);
  assert.deepEqual([refused.status, await refused.json()], [409, { error: 'o workspace não tem origin no GitHub' }]);
});

test('POST refuses a file in no git checkout before any issue is written (#936)', async (t) => {
  const { url, events, calls } = await routes(t, { noCheckout: true });
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [502, { error: 'the decomposition file is in no git checkout' }]);
  assert.deepEqual([events, calls.some((c) => c.query === CREATE_ISSUE)], [[], false]);
});

test('POST on the docs repository\'s default branch refuses 409 before any issue is written; with pr recorded nothing is pushed, so it goes on (#936)', async (t) => {
  const { url, events, calls, git } = await routes(t, { branch: 'trunk' });
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [409, 'the decomposition file\'s checkout is on acme/docs\'s default branch (trunk): the Hive never pushes it']);
  assert.deepEqual([events, calls.some((c) => c.query === CREATE_ISSUE), git.some((a) => a.includes('push'))], [[], false, false]);
  const issues = { design: 7, '1': 101, '1.1': 102, '1.2': 103, '2': 104, '2.1': 105, '2.2': 106 };
  const recorded = await routes(t, { branch: 'trunk', result: { ...PENDING, decompositionIssues: { ...issues, pr: 300 } } });
  assert.equal((await post(recorded.url, CHOICE)).status, 200);
});

test('a result whose decomposition is not a .md file is refused 409, on GET and POST (#936)', async (t) => {
  const { url, calls } = await routes(t, { result: { decomposition: 'decomposition.txt' } });
  for (const res of [await fetch(url), await post(url, CHOICE)]) {
    assert.deepEqual([res.status, await res.json()], [409, { error: 'a decomposição precisa ser um arquivo .md' }]);
  }
  assert.equal(calls.some((c) => c.query === CREATE_ISSUE), false);
});

test('GET says where the delivery will push, or why it cannot: the default branch and no checkout (#936)', async (t) => {
  const read = async (setup: Setup) => (await (await fetch((await routes(t, setup)).url)).json()) as DecompositionPreview;
  const ok = await read({});
  assert.deepEqual([ok.delivery, ok.deliveryRefusal], [{ repository: 'acme/docs', branch: 'hive/7-site', path: 'decomposition.md' }, undefined]);
  const onDefault = await read({ branch: 'trunk' });
  assert.deepEqual([onDefault.delivery?.branch, onDefault.deliveryRefusal], ['trunk', 'the decomposition file\'s checkout is on acme/docs\'s default branch (trunk): the Hive never pushes it']);
  const none = await read({ noCheckout: true });
  assert.deepEqual([none.delivery, none.deliveryRefusal], [undefined, 'the decomposition file is in no git checkout']);
});

test('GET for a file git ignores says it stays local: delivery.local and no refusal, on the docs repository\'s default branch too (#741)', async (t) => {
  for (const branch of ['hive/7-site', 'trunk']) {
    const read = (await (await fetch((await routes(t, { ignored: true, branch })).url)).json()) as DecompositionPreview;
    assert.deepEqual([read.delivery, read.deliveryRefusal], [{ repository: 'acme/docs', branch, path: 'decomposition.md', local: true }, undefined], branch);
  }
});

test('POST commits a hand edit in the file\'s checkout, pushes its branch and opens the PR in the file\'s repository before done; a retry with pr recorded opens none (#936)', async (t) => {
  const dirty = await routes(t, { dirty: true });
  assert.equal((await post(dirty.url, CHOICE)).status, 200);
  const literal = (args: string[]): boolean => args[0] === '--literal-pathspecs';
  assert.deepEqual(dirty.git.filter((args) => args.includes('--')).map(literal), [false, false, true, true, true], 'status, add and commit read the path literally; check-ignore refuses the flag (#544) and hash-object takes a file, not a pathspec (#1240)');
  const plain = dirty.git.map((args) => (literal(args) ? args.slice(1) : args));
  assert.deepEqual(plain.map((args) => args.slice(2)), [
    ['rev-parse', '--show-toplevel'], ['remote', 'get-url', 'origin'], ['branch', '--show-current'], ['check-ignore', '-q', '--', 'decomposition.md'],
    ['fetch', 'origin', '--end-of-options', 'trunk'], ['rev-parse', '--verify', 'origin/trunk:decomposition.md'], ['hash-object', '--', 'decomposition.md'],
    ['status', '--porcelain', '--', 'decomposition.md'], ['add', '--', 'decomposition.md'], ['commit', '-m', 'docs: decomposition for #7', '--', 'decomposition.md'],
    ['push', '-u', 'origin', 'hive/7-site'],
  ]);
  assert.ok(plain.every((args) => args[0] === '-C' && args[1] === dirty.worktree), 'every git call runs in the file\'s checkout');
  const [pr] = dirty.calls.filter((c) => c.query === CREATE_PULL_REQUEST).map((c) => c.variables);
  assert.deepEqual([pr?.repositoryId, pr?.baseRefName, pr?.headRefName], ['RD', 'trunk', 'hive/7-site']);
  const issues = { design: 7, '1': 101, '1.1': 102, '1.2': 103, '2': 104, '2.1': 105, '2.2': 106 };
  const retried = await routes(t, { result: { ...PENDING, decompositionIssues: { ...issues, pr: 300 } } });
  assert.equal((await post(retried.url, CHOICE)).status, 200);
  assert.deepEqual(
    [stepsOf(retried.events), retried.git.map((args) => args[2]), retried.calls.some((c) => c.query === CREATE_PULL_REQUEST)],
    [['done=7', 'markEpic', 'approve'], [], false],
  );
});

test('an ignored file stays local: its issues are written with no Design: line, nothing is committed, pushed or opened, and the stage ends (#741)', async (t) => {
  const github = await routes(t, { ignored: true, dirty: true });
  const res = await post(github.url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(stepsOf(github.events), ['design=7', '1=101', '1.1=102', '1.2=103', '2=104', '2.1=105', '2.2=106', 'done=7', 'markEpic', 'approve']);
  const bodies = github.calls.filter((c) => c.query === CREATE_ISSUE).map((c) => String(c.variables.body));
  assert.deepEqual([bodies.length, bodies.some((body) => /^Design:/m.test(body)), bodies.every((body) => /^Parent: #\d+$/m.test(body))], [6, false, true]);
  assert.equal(github.calls.some((c) => c.query === CREATE_PULL_REQUEST), false);
  assert.deepEqual(github.git.map((args) => args[2]), ['rev-parse', 'remote', 'branch', 'check-ignore'], 'the checkout is read, nothing is staged, committed or pushed');
  const onDefault = await routes(t, { ignored: true, branch: 'trunk' });
  assert.equal((await post(onDefault.url, CHOICE)).status, 200, 'nothing is pushed, so the default branch does not refuse it');
  const local = await routes(t, { task: LOCAL, origin: 'git@github.com:acme/hive.git', ignored: true });
  assert.equal((await post(local.url, CHOICE)).status, 200);
  assert.deepEqual(stepsOf(local.events), ['root=101', '1=102', '1.1=103', '1.2=104', '2=105', '2.1=106', '2.2=107', 'done=101', 'closeTask']);
});

test('with docsDelivery none the preview says the file stays local, and the write commits, pushes and opens nothing and links no design (#1352)', async (t) => {
  const s = await routes(t, { staysLocal: true, dirty: true });
  assert.equal(((await (await fetch(s.url)).json()) as DecompositionPreview).delivery?.local, true);
  const res = await post(s.url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.equal(s.git.some((args) => ['add', 'commit', 'push'].some((word) => args.includes(word))), false);
  assert.equal(s.calls.some((c) => c.query === CREATE_PULL_REQUEST), false);
  const bodies = s.calls.filter((c) => c.query === CREATE_ISSUE).map((c) => String(c.variables.body));
  assert.deepEqual([bodies.length, bodies.some((body) => /^Design:/m.test(body))], [6, false]);
});

test('a recorded pr never reads the checkout, so a moved one cannot block done (#936)', async (t) => {
  const moved = await routes(t, { noCheckout: true, result: { ...PENDING, decompositionIssues: { design: 7, '1': 101, '1.1': 102, '1.2': 103, '2': 104, '2.1': 105, '2.2': 106, pr: 300 } } });
  assert.equal((await post(moved.url, CHOICE)).status, 200);
  assert.deepEqual([stepsOf(moved.events), moved.git], [['done=7', 'markEpic', 'approve'], []]);
});

test('a failed push answers 502 with git\'s words; the issues stay recorded and neither pr nor done is (#936)', async (t) => {
  const { url, events } = await routes(t, { pushFails: 'rejected: non-fast-forward' });
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [502, { error: 'rejected: non-fast-forward' }]);
  assert.deepEqual(stepsOf(events), ['design=7', '1=101', '1.1=102', '1.2=103', '2=104', '2.1=105', '2.2=106']);
});

test('a GitHub error answers 502 with its message; the steps done stay recorded and the stage does not end (#865)', async (t) => {
  const { url, events } = await routes(t, { fail: 'was submitted too quickly' });
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [502, { error: 'was submitted too quickly' }]);
  assert.deepEqual(stepsOf(events), ['design=7', '1=101']);
});

test('a write still failing on a transient error after the retries answers 502 with code transient and logs gh\'s words at warn; another error carries no code and its words are not logged (#702, #1352)', async (t) => {
  const message = 'HTTP 502: Bad Gateway (https://api.github.com/graphql)';
  const transient = await routes(t, { fail: message });
  const res = await post(transient.url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [502, { error: message, code: 'transient' }]);
  assert.deepEqual(transient.lines, [
    'INFO decomposition #7: write to github started, steps recorded: 0', `WARN decomposition #7: GitHub still failing after the retries: ${message}`,
    'WARN decomposition #7: write stopped with 502 (transient), steps recorded: 2',
  ]);
  assert.deepEqual(stepsOf(transient.events), ['design=7', '1=101']);
  assert.equal(transient.calls.filter((c) => c.query === CREATE_ISSUE).length, 4, 'one created, then three attempts at the second');
  const plain = await routes(t, { fail: 'was submitted too quickly' });
  const refused = await post(plain.url, CHOICE);
  assert.deepEqual([refused.status, await refused.json()], [502, { error: 'was submitted too quickly' }]);
  assert.deepEqual(plain.lines, ['INFO decomposition #7: write to github started, steps recorded: 0', 'WARN decomposition #7: write stopped with 502, steps recorded: 2']);
});

test('a write\'s lines tell its start, the issues it created and its PR, with no title, link or path (#1352)', async (t) => {
  const { url, lines } = await routes(t);
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.deepEqual(lines.map((line) => line.replace(/in [\d.]+ s/, 'in T')), [
    'INFO decomposition #7: write to github started, steps recorded: 0', 'INFO decomposition #7: write ended in T, created 6: 101, 102, 103, 104, 105, 106, PR #300',
  ]);
});

const DOCS_PR = 'https://github.com/acme/docs/pull/300';
const HEAD = 'a'.repeat(40);

test('POST on a decomposition already written ends the stage; in a stage that creates no tasks it is a 409 and approves nothing (#865, #1352)', async (t) => {
  const result = { ...PENDING, decompositionIssues: { done: 7 } };
  const written = await routes(t, { result });
  assert.equal((await post(written.url, CHOICE)).status, 200);
  assert.deepEqual(written.events.map((e) => e.type), ['markEpic', 'approve']);
  const later = await routes(t, { result, onApprove: [] });
  const res = await post(later.url, CHOICE);
  assert.deepEqual([res.status, await res.json(), later.events], [409, { error: 'a decomposição já foi escrita no GitHub' }, []]);
});

test('POST after a full write starts the merge, with the file gone too, and writes nothing (#1352)', async (t) => {
  const s = await routes(t, { merges: true, result: { decomposition: 'nope.md', decompositionIssues: { done: 7, pr: 300 } }, prs: [{ url: DOCS_PR, state: 'open' }] });
  assert.equal((await post(s.url, { heads: { [DOCS_PR]: HEAD } })).status, 200);
  await until(async () => s.events.some((e) => e.type === 'approve'));
  assert.deepEqual([s.merged, s.git, s.calls, s.events.some((e) => e.type === 'decompositionIssue')], [[DOCS_PR], [], [], false]);
});

test('POST after a partial write creates only what was missing, then merges (#1352)', async (t) => {
  const s = await routes(t, { merges: true, result: { ...PENDING, decompositionIssues: { design: 7, '1': 90 } } });
  assert.equal((await post(s.url, CHOICE)).status, 200);
  await until(async () => s.events.some((e) => e.type === 'approve'));
  assert.equal(s.calls.filter((c) => c.query === CREATE_ISSUE).length, 5);
  assert.deepEqual(s.merged, [DOCS_PR]);
});

test('on a branch with other files one press creates and merges when the page showed the pushed commit; else it is refused as unseen, logged, and the next press merges (#1311, #1352)', async (t) => {
  const onTask: TaskPr[] = [{ url: DOCS_PR, state: 'open' }];
  const pushed = await routes(t, { merges: true, alsoCode: true, prs: onTask });
  assert.equal((await post(pushed.url, { ...CHOICE, heads: { [DOCS_PR]: HEAD } })).status, 200);
  await until(async () => pushed.events.some((e) => e.type === 'approve'));
  assert.deepEqual(pushed.merged, [DOCS_PR]);
  for (const prs of [onTask, []]) { // its PR open before the press, or opened by it
    const s = await routes(t, { merges: true, alsoCode: true, prs });
    const first = await post(s.url, CHOICE);
    assert.deepEqual([first.status, await first.json()], [409, { error: 'o PR #300 tem commits que a lista não mostrou', code: 'merge' }]);
    assert.ok(s.lines.includes('WARN approval merge #7: refused: PR #300 (unseen)'), s.lines.join('\n'));
    assert.equal((await post(s.url, { heads: { [DOCS_PR]: HEAD } })).status, 200);
    await until(async () => s.events.some((e) => e.type === 'approve'));
    assert.deepEqual([s.merged, s.calls.filter((c) => c.query === CREATE_ISSUE).length], [[DOCS_PR], 6]);
    for (const word of ['Site for XPTO', 'https:', 'decomposition.md', 'acme']) assert.ok(!s.lines.join('\n').includes(word), word);
  }
});

test('POST …/approve refuses 409 while a decomposition is not on GitHub, from whichever door it comes, and approves once it is (#865)', async (t) => {
  const pending = await routes(t);
  const refused = await post(`${pending.base}/approve`, {});
  assert.deepEqual([refused.status, await refused.json()], [409, { error: 'a decomposição ainda não foi escrita: use o botão de criar' }]);
  assert.deepEqual(pending.events, []);
  const written = await routes(t, { result: { ...PENDING, decompositionIssues: { done: 7 } } });
  assert.equal((await post(`${written.base}/approve`, {})).status, 200);
  assert.deepEqual(written.events.map((e) => e.type), ['markEpic', 'approve'], 'as its write would have ended it (#1240)');
});

test('with no GitHub source there is nowhere to write the tree: approve is plain (#865)', async (t) => {
  const { base, events } = await routes(t, { sources: [] });
  assert.equal((await post(`${base}/approve`, {})).status, 200);
  assert.deepEqual(events.map((e) => e.type), ['approve']);
});

test('GET answers a fixed 500 for a local read failure, without the path, and 413 for a file over 256 KB (#865)', async (t) => {
  const { url, worktree } = await routes(t);
  await t.test('a file it cannot read answers 500', { skip: NO_POSIX_FAULTS }, async () => {
    await chmod(join(worktree, 'decomposition.md'), 0o000); // win32: chmod 000 does not stop the owner reading it
    const failed = await fetch(url);
    assert.deepEqual([failed.status, await failed.json()], [500, { error: 'não foi possível ler o decomposition.md' }]);
  });
  const big = await routes(t, { text: 'x'.repeat(256 * 1024 + 1) });
  const refused = await fetch(big.url);
  assert.deepEqual([refused.status, await refused.json()], [413, { error: 'o decomposition.md passa de 256 KB' }]);
});

test('the goal\'s file is read on its machine under FILE_MAX: a machine that answers too_large for it is a 413 (#160)', async (t) => {
  const tooLarge = async (): Promise<never> => { throw new MachineError('file over the cap', { code: MachineError.TOO_LARGE }); };
  const exec: Exec = async () => ({ stdout: '' });
  const { url } = await routes(t, { machine: fakeMachine({ exec, fs: { readFile: tooLarge as Machine['fs']['readFile'] } }) });
  const refused = await fetch(url);
  assert.deepEqual([refused.status, await refused.json()], [413, { error: 'o decomposition.md passa de 256 KB' }]);
});

test('POST on a GitHub goal under epics show stamps it an epic with its source\'s epicFollows and switchAt, after done and right before the approve (#556)', async (t) => {
  for (const epics of ['show'] as const) {
    const { url, events } = await routes(t, { sources: [{ ...GITHUB_ENTRY, epics }] });
    assert.equal((await post(url, CHOICE)).status, 200, epics);
    assert.deepEqual(events.slice(-3), [
      { type: 'decompositionIssue', taskId: 'board:I7', id: 'done', value: 7 },
      { type: 'markEpic', taskId: 'board:I7', epic: { follows: 'aheadThenBehind', switchAt: 'fila', deleteActivity: false } },
      { type: 'approve', activityId: activityIdOf('board:I7') },
    ], epics);
  }
});

test('POST stamps nothing under epics run, nor on a goal whose source is no GitHub source of the Comb: the approve goes on as before (#556)', async (t) => {
  const ignored = await routes(t, { sources: [{ ...GITHUB_ENTRY, epics: 'run' }] });
  assert.equal((await post(ignored.url, CHOICE)).status, 200);
  const foreign = await routes(t, { task: { ...GOAL, item: { ...GOAL.item, source: 'notes' } } });
  assert.equal((await post(foreign.url, CHOICE)).status, 200);
  for (const { events } of [ignored, foreign]) {
    assert.deepEqual(events.slice(-2).map((e) => e.type), ['decompositionIssue', 'approve']);
    assert.equal(events.some((e) => e.type === 'markEpic'), false);
  }
});

test('POST on a GitHub goal whose file sits in a GitLab checkout links /-/blob/ with GitLab anchors, opens the MR through the host\'s account and records its iid (#1053)', async (t) => {
  const gitlab = fakeGitlabApi({
    'GET projects/acme%2Fdocs': { id: 42, default_branch: 'trunk' },
    'POST projects/acme%2Fdocs/merge_requests': { iid: 12, web_url: 'https://gitlab.com/acme/docs/-/merge_requests/12' },
  });
  const { url, events, calls } = await routes(t, { docsOrigin: 'git@gitlab.com:acme/docs.git', gitlab: async (host) => (host === 'gitlab.com' ? gitlab.api : undefined) });
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(stepsOf(events), ['design=7', '1=101', '1.1=102', '1.2=103', '2=104', '2.1=105', '2.2=106', 'pr=12', 'done=7', 'markEpic', 'approve']);
  const bodies = calls.filter((c) => c.query === CREATE_ISSUE).map((c) => String(c.variables.body));
  assert.match(bodies[2], /^Design: https:\/\/gitlab\.com\/acme\/docs\/-\/blob\/trunk\/decomposition\.md#1-backend$/m);
  assert.deepEqual(calls.filter((c) => c.query === CREATE_ISSUE).map((c) => c.variables.repositoryId), Array<string>(6).fill('R1'), 'the issues stay in the goal\'s GitHub repository');
  assert.equal(calls.some((c) => c.query === CREATE_PULL_REQUEST), false);
  const [opened] = gitlab.calls.filter((c) => c.method === 'POST');
  assert.ok(opened);
  assert.match(String((opened.body as { description?: unknown }).description), /^The decomposition of https:\/\/github\.com\/acme\/site\/issues\/7\. .* once this merge request merges\.$/);
});

const NO_ACCOUNT = 'no GitLab account for gitlab.com: connect one in Settings › Accounts';

test('a file in a GitLab checkout with no account: GET shows the refusal naming the host, POST refuses 409 before any issue is written or anything pushed (#1053)', async (t) => {
  const { url, events, calls, git } = await routes(t, { docsOrigin: 'git@gitlab.com:acme/docs.git' });
  const read = (await (await fetch(url)).json()) as DecompositionPreview;
  assert.deepEqual([read.deliveryRefusal, 'delivery' in read], [NO_ACCOUNT, false]);
  const res = await post(url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [409, { error: NO_ACCOUNT }]);
  assert.deepEqual([events, calls.some((c) => c.query === CREATE_ISSUE), git.some((a) => a.includes('push'))], [[], false, false]);
});

test('a file already on the default branch is written with its Design: links and no PR, even from a checkout on that branch (#1240)', async (t) => {
  const { url, events, calls, git } = await routes(t, { onDefault: true, branch: 'trunk' });
  assert.deepEqual(((await (await fetch(url)).json()) as DecompositionPreview).delivery, { repository: 'acme/docs', path: 'decomposition.md', branch: 'trunk', onDefault: true });
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.deepEqual(stepsOf(events).slice(-2), ['markEpic', 'approve']);
  assert.equal(stepsOf(events).some((step) => step.startsWith('pr=')), false);
  assert.equal(git.some((args) => args.includes('push') || args.includes('commit')), false);
  assert.match(JSON.stringify(calls.filter((c) => c.query === CREATE_ISSUE)), /acme\/docs\/blob\/trunk\/decomposition\.md/);
});

test('a stage that also merges: the issues, the decomposition\'s PR on the task, then it and the task\'s other PR merged and the stage ended, for a GitHub goal and a local one (#1240)', async (t) => {
  const [DOCS_PR, OTHER] = ['https://github.com/acme/docs/pull/300', 'https://github.com/acme/site/pull/9'];
  for (const [task, last] of [[GOAL, ['markEpic', 'approve']], [LOCAL, ['closeTask']]] as const) {
    const s = await routes(t, { merges: true, task, origin: 'git@github.com:acme/site.git', prs: [{ url: OTHER, state: 'open' }] });
    assert.equal((await post(s.url, { ...CHOICE, methods: { 'acme/site': 'merge' }, heads: { [OTHER]: 'a'.repeat(40) } })).status, 200);
    await until(async () => s.events.at(-1)?.type === last.at(-1));
    const steps = stepsOf(s.events);
    assert.ok(steps.indexOf('decompositionPr') < steps.indexOf('pr=300'), 'on the task before its record, so a retry never loses it');
    assert.deepEqual(s.merged, [DOCS_PR, OTHER], 'the decomposition\'s first');
    assert.deepEqual(steps.filter((step) => step !== 'approvalMerge' && step !== 'prStates').slice(-last.length), [...last]);
  }
});

test('a decomposition\'s branch that carries anything else is never merged by the press that opened its PR: it stays open on the task (#1240)', async (t) => {
  const s = await routes(t, { merges: true, alsoCode: true });
  const res = await post(s.url, CHOICE);
  assert.deepEqual([res.status, await res.json()], [409, { error: 'o PR #300 tem commits que a lista não mostrou', code: 'merge' }]);
  const steps = stepsOf(s.events);
  assert.deepEqual([steps.includes('decompositionPr'), steps.includes('approvalMerge'), steps.includes('approve'), s.merged], [true, false, false, []]);
});

test('in a wait with its CI still to pass, the tasks are created and the decomposition\'s PR opened, and nothing is merged: the approval stays (#1240)', async (t) => {
  const s = await routes(t, { merges: true, waitsCi: true });
  assert.equal((await post(s.url, CHOICE)).status, 200);
  const steps = stepsOf(s.events);
  assert.deepEqual([steps.at(-1)?.startsWith('done='), steps.includes('decompositionPr'), steps.includes('approvalMerge'), steps.includes('approve'), s.merged], [true, true, false, false, []]);
});

test('a malformed methods is 400 before anything is written; without merge the decomposition\'s PR stays off the task (#1240)', async (t) => {
  const bad = await routes(t, { merges: true });
  assert.deepEqual([(await post(bad.url, { ...CHOICE, methods: 'squash' })).status, bad.events], [400, []]);
  const plain = await routes(t);
  assert.equal((await post(plain.url, CHOICE)).status, 200);
  assert.deepEqual([plain.events.some((e) => e.type === 'decompositionPr'), plain.merged], [false, []]);
});

test('a merge that cannot start after the write answers with code merge: everything is written and the task keeps awaiting (#1240)', async (t) => {
  const s = await routes(t, { merges: true, hostFails: true });
  const res = await post(s.url, CHOICE);
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as { code?: string }).code, 'merge');
  const steps = stepsOf(s.events);
  assert.equal(steps.at(-1)?.startsWith('done='), true);
  assert.deepEqual([steps.includes('approve'), s.merged], [false, []]);
});

test('a goal on a distro is read and written with that machine\'s gh and git alone (#1329)', async (t) => {
  const { url, asked, calls, git } = await routes(t, { onDistro: true });
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await post(url, CHOICE)).status, 200);
  assert.deepEqual([...new Set(asked)], ['wsl:X']);
  assert.ok(calls.some((c) => c.query === CREATE_ISSUE) && calls.some((c) => c.query === CREATE_PULL_REQUEST));
  assert.ok(git.some((args) => args.includes('push')));
});
