import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf, prsOf } from '../src/activities.js';
import { type ApprovalMerger, createApprovalMerger, type MergeHosts, mergeHosts } from '../src/approval-merge.js';
import { clientOf } from '../src/github-on.js';
import { type MergeOutcome, type MergePress, type MergeRead, pressOfBody } from '../src/merge-step.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { ApprovalMerge, CombConfig, HiveEvent, Item, Stage, State, Task, TaskPr, Transition, WaitCondition } from '../src/types.js';
import { fakeLog, GITHUB_ENTRY } from './fakes.js';
import { flowed } from './fixtures/main-flow.js';
import { activityIdOf, withWork } from './fixtures/work.js';
import { fakeGh, until } from './pr-server.js';

// An approval that merges (#1240), over the real reducer and hosts that answer from a table.

const ID = 'board:item1';
const ACTIVITY = activityIdOf(ID);
const SINCE = '2026-12-19T10:00:00.000Z';
const [ONE, TWO] = [11, 12].map((n) => `https://github.com/acme/app/pull/${n}`) as [string, string];
const DOCS = 'https://github.com/acme/docs/pull/4';
const HEAD = 'a'.repeat(40);
const READY: MergeRead = { state: 'open', head: HEAD, canPush: true, methods: ['merge', 'squash'], mergeState: 'clean' };
const WAITING: MergeRead = { ...READY, mergeState: 'blocked', checks: 'pending' };
const SEEN: MergePress = { methods: {}, heads: { [ONE]: HEAD, [TWO]: HEAD, [DOCS]: HEAD } }; // what the page showed
const ITEM: Item = { itemId: ID, id: '1', title: 'Goal', body: '', url: 'https://github.com/acme/app/issues/1', source: 'board' };
const TRANSITIONS: Transition[] = [{ from: 'Split', to: 'Build', when: 'approved' }, { from: 'Split', to: 'Build', when: 'feedback' }];
const BOARD = { ...GITHUB_ENTRY, name: 'board', epics: 'show' };
const CONFIG = { comb: { sources: [BOARD], hiveSource: true } as unknown as CombConfig };

interface Setup { onApprove?: Stage['onApprove']; prs?: TaskPr[]; result?: Record<string, unknown>; item?: Item; merge?: ApprovalMerge; passed?: WaitCondition[]; noExit?: boolean } // passed: the stage is a wait on approval, ci and merge, with these passed
const open = (...urls: string[]): TaskPr[] => urls.map((url) => ({ url, state: 'open' }));
function stateOf({ onApprove = ['merge'], prs = open(ONE, TWO), result = {}, item = ITEM, merge, passed, noExit = false }: Setup): State {
  const asks: Partial<Stage> = passed === undefined ? { prompt: '/x', approval: true } : { action: 'wait', conditions: ['approval', 'ci', 'merge'] };
  const stages: Stage[] = [{ name: 'Split', from: { board: ['Splitting'] }, ...asks, onApprove }, { name: 'Build', from: { board: ['Building'] } }];
  const task: Task = { item, stage: 'Split', boardColumn: 'Splitting', auto: true, workspace: 'hive', ...(item.source === undefined ? { created: true as const } : {}) };
  const approval = { since: SINCE, ...(merge === undefined ? {} : { merge }) };
  return withWork({ ...initialState(0), signal: 'red', workspaces: ['hive'], syncs: { board: {} }, ...flowed(stages, noExit ? [] : TRANSITIONS), tasks: [task] }, item.itemId, { approval, ...(passed === undefined ? {} : { wait: { stage: 'Split', since: SINCE, passed }, ci: { stage: 'Split', since: SINCE, reran: [], passedHeads: [HEAD] } }) }, { prs, result });
}

interface Fake { merger: ApprovalMerger; events: HiveEvent[]; calls: string[]; logged: string[]; reads: Record<string, MergeRead | Error>; state(): State; reopen(): void; ciPassedOn(head: string): void; send(event: HiveEvent): void }
/** reads: what each PR answers now, changed by the test; a merge makes its PR read merged unless `onMerge` answers instead. */
function fake(setup: Setup = {}, onMerge?: (url: string, f: Fake) => MergeOutcome | undefined): Fake {
  const { log, lines: logged } = fakeLog();
  let live = stateOf(setup);
  const send = (event: HiveEvent): void => { f.events.push(event); live = reduce(live, event).state; };
  const read = async (url: string): Promise<MergeRead> => {
    f.calls.push(`read ${url.split('/').at(-1)}`);
    const answer = f.reads[url] ?? READY;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const hosts: MergeHosts = {
    read, shown: async (url) => read(url),
    merge: async (url, { method, head }) => {
      f.calls.push(`merge ${url.split('/').at(-1)} ${method} ${head === HEAD}`);
      const answered = onMerge?.(url, f);
      if (answered !== undefined) return answered;
      f.reads[url] = { ...READY, state: 'merged' };
      return { kind: 'merged', publish: async () => { f.calls.push(`publish ${url.split('/').at(-1)}`); } };
    },
  };
  const merger = createApprovalMerger({ hosts, state: () => live, config: () => CONFIG, dispatch: async (event) => send(event), log });
  const f: Fake = { merger, events: [], calls: [], logged, reads: {}, state: () => live, send,
    reopen: () => { live = { ...live, activities: live.activities.map((a) => (a.wait === undefined ? a : { ...a, wait: { ...a.wait, passed: [] } })) }; },
    ciPassedOn: (head) => { live = { ...live, activities: live.activities.map((a) => (a.ci === undefined ? a : { ...a, ci: { ...a.ci, passedHeads: [head] } })) }; } };
  return f;
}
const approvalOf = (f: Fake): ApprovalMerge | undefined => activityOf(f.state(), ID)?.approval?.merge;
const lines = (f: Fake): string[] => (approvalOf(f)?.prs ?? []).map((pr) => pr.refusal ?? pr.state);
const stage = (f: Fake): string | undefined => f.state().tasks[0]?.stage;
const merges = (f: Fake): string[] => f.calls.filter((call) => call.startsWith('merge'));
const settled = (f: Fake, check: () => boolean): Promise<void> => until(async () => check() && f !== undefined);

test('approving merges the PRs in order at the heads read, with the method sent for each repository, then moves the task (#1240)', async () => {
  const f = fake({ prs: open(ONE, DOCS) });
  assert.equal(await f.merger.finish(ACTIVITY, { ...SEEN, methods: { 'acme/docs': 'merge', 'acme/app': 'rebase' } }), undefined);
  await settled(f, () => stage(f) === 'Build');
  assert.deepEqual(merges(f), ['merge 11 squash true', 'merge 4 merge true'], 'a method the repository refuses takes the first it allows');
  assert.ok(f.calls.includes('publish 11') && f.calls.includes('publish 4'));
  assert.deepEqual(prsOf(f.state(), ID).map((pr) => pr.state), ['merged', 'merged']);
});

test('with no open PR, or in a stage that does not merge, approving only moves the task (#1240)', async () => {
  for (const setup of [{ prs: [] }, { prs: [{ url: ONE, state: 'merged' as const }] }, { onApprove: [] }]) {
    const f = fake(setup);
    assert.equal(await f.merger.finish(ACTIVITY, SEEN), undefined);
    assert.deepEqual([stage(f), f.calls, f.events.map((e) => e.type)], ['Build', [], ['approve']]);
  }
});

test('in a wait whose other conditions are still to pass nothing merges and the approval stays, whatever ends it; once they pass it merges (#1240)', async () => {
  const held = fake({ passed: [] });
  assert.equal(await held.merger.finish(ACTIVITY, SEEN), undefined);
  assert.deepEqual([held.calls, held.events, approvalOf(held)], [[], [], undefined]);
  const free = fake({ passed: ['ci'] });
  assert.equal(await free.merger.finish(ACTIVITY, SEEN), undefined);
  await settled(free, () => merges(free).length === 2);
});

test('an unreadable PR fails the press and starts nothing; a second press while one merges is refused (#1240)', async () => {
  const f = fake();
  f.reads[TWO] = new Error('gh: HTTP 500');
  assert.deepEqual(await f.merger.finish(ACTIVITY, SEEN), { status: 502, message: 'gh: HTTP 500' });
  assert.deepEqual([f.events, stage(f)], [[], 'Split']);
  f.reads[TWO] = WAITING;
  f.reads[ONE] = WAITING;
  assert.equal(await f.merger.finish(ACTIVITY, SEEN), undefined);
  assert.equal((await f.merger.finish(ACTIVITY, SEEN))?.status, 409);
});

test('only the commits the page showed are merged: a push or a PR added since starts nothing and names the PR (#1240)', async () => {
  const other = { ...SEEN.heads, [TWO]: 'b'.repeat(40) };
  for (const heads of [other, { [ONE]: HEAD }, {}]) {
    const f = fake();
    const refusal = await f.merger.finish(ACTIVITY, { methods: {}, heads });
    const pr = Object.keys(heads).length === 0 ? 11 : 12;
    assert.deepEqual([refusal, f.events, merges(f)], [{ status: 409, message: `o PR #${pr} tem commits que a lista não mostrou` }, [], []]);
  }
});

test('a wait whose CI goes back while the run is under way merges nothing until it passes again (#1240)', async () => {
  const f = fake({ passed: ['ci'], prs: open(ONE) });
  f.reads[ONE] = WAITING;
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => lines(f)[0] === 'checks');
  f.reads[ONE] = READY;
  f.reopen();
  await f.merger.readAll();
  assert.deepEqual([merges(f), lines(f)], [[], ['checks']]);
});

test('a commit the wait\'s CI has not passed on waits for it, however the CI stood before the push (#1240)', async () => {
  const f = fake({ passed: ['ci'], prs: open(ONE) });
  f.ciPassedOn('b'.repeat(40));
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => lines(f)[0] === 'checks');
  await f.merger.readAll();
  assert.deepEqual(merges(f), []);
  f.ciPassedOn(HEAD);
  await f.merger.readAll();
  assert.equal(merges(f).length, 1);
});

test('each refusal stops the run with its reason and keeps what merged; approving again merges only what is left (#1240)', async () => {
  const cases: [Partial<MergeRead>, string, string | undefined][] = [
    [{ mergeState: 'conflicts', base: 'main' }, 'conflict', 'main'], [{ mergeState: 'blocked', checks: 'failed', base: 'main' }, 'checks', undefined],
    [{ canPush: false }, 'permission', undefined], [{ mergeState: 'blocked' }, 'other', undefined],
  ];
  for (const [read, refusal, base] of cases) {
    const f = fake({ prs: open(ONE, TWO, DOCS) });
    f.reads[TWO] = { ...READY, ...read };
    await f.merger.finish(ACTIVITY, SEEN);
    await settled(f, () => approvalOf(f)?.state === 'refused');
    assert.deepEqual([lines(f), approvalOf(f)?.prs[1]?.base, stage(f)], [['merged', refusal, 'queued'], base, 'Split']);
    f.reads[TWO] = READY;
    await f.merger.finish(ACTIVITY, SEEN);
    await settled(f, () => stage(f) === 'Build');
    assert.deepEqual(merges(f).map((call) => call.split(' ')[1]), ['11', '12', '4']);
  }
});

test('a required check still running holds the run; the tick after it passes merges and moves the task, and one that fails refuses (#1240)', async () => {
  const f = fake({ prs: open(ONE) });
  f.reads[ONE] = WAITING;
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => lines(f)[0] === 'checks');
  await f.merger.readAll();
  assert.deepEqual([merges(f), f.events.filter((e) => e.type === 'approvalMerge').length], [[], 2], 'a tick that changes nothing writes nothing');
  f.reads[ONE] = READY;
  await f.merger.readAll();
  assert.deepEqual([stage(f), merges(f)], ['Build', ['merge 11 squash true']]);
  const failed = fake({ prs: open(ONE) });
  failed.reads[ONE] = WAITING;
  await failed.merger.finish(ACTIVITY, SEEN);
  await settled(failed, () => lines(failed)[0] === 'checks');
  failed.reads[ONE] = { ...WAITING, checks: 'failed' };
  await failed.merger.readAll();
  assert.deepEqual([lines(failed), merges(failed)], [['checks'], []]);
  assert.equal(approvalOf(failed)?.state, 'refused');
});

test('a head pushed after the approval is never merged (#1240)', async () => {
  const f = fake({ prs: open(ONE) });
  f.reads[ONE] = WAITING;
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => lines(f)[0] === 'checks');
  f.reads[ONE] = { ...READY, head: 'b'.repeat(40) };
  await f.merger.readAll();
  assert.deepEqual([lines(f), merges(f)], [['headMoved'], []]);
});

test('in a wait whose CI passed on the pushed commit, the run is refused for the push, never left waiting (#1240)', async () => {
  const f = fake({ passed: ['ci'], prs: open(ONE) });
  f.reads[ONE] = WAITING;
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => lines(f)[0] === 'checks');
  f.reads[ONE] = { ...READY, head: 'b'.repeat(40) };
  f.ciPassedOn('b'.repeat(40));
  await f.merger.readAll();
  assert.deepEqual([lines(f), merges(f)], [['headMoved'], []]);
});

test('a run found merging after a restart reads the PR first, so one the host merged is not merged twice (#1240)', async () => {
  const f = fake({ prs: open(ONE), merge: { state: 'running', prs: [{ url: ONE, method: 'squash', head: HEAD, state: 'merging' }] } });
  f.reads[ONE] = { ...READY, state: 'merged' };
  await f.merger.readAll();
  assert.deepEqual([stage(f), merges(f)], ['Build', []]);
});

test('a merge call that fails is read again: merged all the same goes on, still open is refused, unreadable waits for the next tick (#1240)', async () => {
  const failure: MergeOutcome = { kind: 'failed', err: new Error('socket hang up'), what: 'write' };
  const took = fake({ prs: open(ONE) }, (url, f) => { f.reads[url] = { ...READY, state: 'merged' }; return failure; });
  await took.merger.finish(ACTIVITY, SEEN);
  await settled(took, () => stage(took) === 'Build');
  const refused = fake({ prs: open(ONE) }, () => failure);
  await refused.merger.finish(ACTIVITY, SEEN);
  await settled(refused, () => lines(refused)[0] === 'other');
  const lost = fake({ prs: open(ONE) }, (url, f) => { f.reads[url] = new Error('offline'); return failure; });
  await lost.merger.finish(ACTIVITY, SEEN);
  await settled(lost, () => lost.calls.length === 4);
  assert.deepEqual(lines(lost), ['merging']);
});

test('a PR merged on its host counts, and a closed one leaves the list (#1240)', async () => {
  const f = fake({ prs: open(ONE, TWO) });
  f.reads[ONE] = { ...READY, state: 'merged' };
  f.reads[TWO] = { ...READY, state: 'closed' };
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => stage(f) === 'Build');
  assert.deepEqual([merges(f), prsOf(f.state(), ID).map((pr) => pr.state)], [[], ['merged', 'closed']]);
});

test('the only PR closed on its host leaves the approval awaiting, with nothing merged (#1240)', async () => {
  const f = fake({ prs: open(ONE) });
  f.reads[ONE] = { ...READY, state: 'closed' };
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => prsOf(f.state(), ID)[0]?.state === 'closed' && approvalOf(f) === undefined);
  assert.deepEqual([stage(f), activityOf(f.state(), ID)?.approval], ['Split', { since: SINCE }]);
});

test('a PR on the branch of one already merged waits one tick for its host to retarget it, then is refused: it never merges there (#1240)', async () => {
  const first: MergeRead = { ...READY, base: 'main', branch: 'slice-1' };
  const second: MergeRead = { ...READY, base: 'slice-1', branch: 'slice-2' };
  const stacked = (): Fake => {
    const f = fake({}, (url, own) => {
      own.reads[url] = { ...own.reads[url]!, state: 'merged' };
      return { kind: 'merged', publish: async () => undefined };
    });
    Object.assign(f.reads, { [ONE]: first, [TWO]: second });
    return f;
  };
  const retargeted = stacked();
  await retargeted.merger.finish(ACTIVITY, SEEN);
  await settled(retargeted, () => lines(retargeted)[1] === 'checks');
  retargeted.reads[TWO] = { ...second, base: 'main' };
  await retargeted.merger.readAll();
  assert.deepEqual([merges(retargeted).length, stage(retargeted)], [2, 'Build']);
  const left = stacked();
  await left.merger.finish(ACTIVITY, SEEN);
  await settled(left, () => lines(left)[1] === 'checks');
  await left.merger.readAll();
  assert.deepEqual([lines(left), merges(left).length, stage(left)], [['merged', 'staleBase'], 1, 'Split']);
  const open2 = fake({ prs: open(ONE, TWO) });
  Object.assign(open2.reads, { [ONE]: { ...first, base: 'slice-2' }, [TWO]: { ...second, base: 'main' } });
  await open2.merger.finish(ACTIVITY, SEEN);
  await settled(open2, () => stage(open2) === 'Build');
  assert.equal(merges(open2).length, 2, 'a slice goes into its integration PR while that one is open');
  const reopened = fake({ prs: [{ url: DOCS.replace('docs', 'app'), state: 'closed' }, ...open(ONE, TWO)] });
  Object.assign(reopened.reads, { [DOCS.replace('docs', 'app')]: { ...first, state: 'closed', branch: 'feature' }, [ONE]: { ...first, base: 'feature' }, [TWO]: { ...second, base: 'main', branch: 'feature' } });
  await reopened.merger.finish(ACTIVITY, SEEN);
  await settled(reopened, () => stage(reopened) === 'Build');
  assert.equal(merges(reopened).length, 2, 'the branch has an open PR too, which carries the code on');
});

test('a stage whose approved transition went away while the run waited gets its approval back, and no tick tries again (#1240)', async () => {
  const f = fake({ prs: open(ONE), noExit: true });
  await f.merger.finish(ACTIVITY, SEEN);
  await settled(f, () => merges(f).length === 1 && approvalOf(f) === undefined);
  const count = f.events.length;
  await f.merger.readAll();
  assert.deepEqual([stage(f), f.events.length, activityOf(f.state(), ID)?.approval], ['Split', count, { since: SINCE }]);
});

test('a move, a feedback and the task gone stop the run before its next PR (#1240)', async () => {
  const stops: HiveEvent[] = [{ type: 'moveToStage', taskId: ID, stage: 'Build' }, { type: 'feedback', activityId: ACTIVITY, text: 'no', start: false }];
  for (const event of stops) {
    const f = fake({ prs: open(ONE, TWO) });
    f.reads[TWO] = WAITING;
    await f.merger.finish(ACTIVITY, SEEN);
    await settled(f, () => lines(f)[1] === 'checks');
    f.send(event);
    f.reads[TWO] = READY;
    await f.merger.readAll();
    assert.deepEqual([merges(f), stage(f)], [['merge 11 squash true'], 'Build'], event.type);
  }
  const moved = fake({ prs: open(ONE, TWO) }, (_url, f) => { f.send(stops[0]!); return undefined; });
  await moved.merger.finish(ACTIVITY, SEEN);
  await settled(moved, () => prsOf(moved.state(), ID)[0]?.state === 'merged');
  await moved.merger.readAll();
  assert.deepEqual(merges(moved), ['merge 11 squash true'], 'moved while the host merged the first');
});

test('the stage ends as its decomposition asks, after a refusal too: an epic stamped first, a local goal closed, one in the hive approved (#1240)', async () => {
  const done = { decomposition: 'd.md', decompositionIssues: { done: 3 } };
  const both: Stage['onApprove'] = ['createTasks', 'merge'];
  const local: Item = { itemId: ID, id: 'HIVE-1', title: 'Goal', body: '', url: '' };
  const cases: [Setup, string[]][] = [
    [{ onApprove: both, result: done }, ['markEpic', 'approve']], [{ onApprove: both, result: done, item: local }, ['closeTask']],
    [{ onApprove: both, result: { ...done, decompositionTarget: 'hive' }, item: local }, ['markEpic', 'approve']], [{ onApprove: both, result: { ...done, decompositionTarget: 'hive' } }, ['approve']],
    [{ onApprove: ['merge'], result: done }, ['approve']], [{ onApprove: both }, ['approve']],
  ];
  for (const [setup, types] of cases) {
    const f = fake({ ...setup, prs: [] });
    await f.merger.finish(ACTIVITY, SEEN);
    assert.deepEqual(f.events.map((e) => e.type), types, JSON.stringify(setup));
  }
});

test('rows are the PRs in merge order with the methods each repository allows, none for one that could not be read (#1240)', async () => {
  const f = fake({ prs: open(ONE, DOCS) });
  f.reads[DOCS] = new Error('offline');
  assert.deepEqual(await f.merger.rows(f.state().tasks[0]!), [{ url: ONE, methods: ['merge', 'squash'], head: HEAD }, { url: DOCS, methods: [] }]);
});

test('a body\'s methods are a record of merge methods and its heads one of commits, none when left out (#1240)', () => {
  const none = { methods: {}, heads: {} };
  assert.deepEqual([pressOfBody(undefined), pressOfBody({}), pressOfBody({ methods: { 'acme/app': 'squash' }, heads: { [ONE]: HEAD } })], [none, none, { methods: { 'acme/app': 'squash' }, heads: { [ONE]: HEAD } }]);
  for (const methods of [[], 'squash', 7, { 'acme/app': 'fast' }]) assert.equal(pressOfBody({ methods }), undefined, JSON.stringify(methods));
  for (const heads of [[], HEAD, { [ONE]: 'main' }, { [ONE]: 7 }]) assert.equal(pressOfBody({ heads }), undefined, JSON.stringify(heads));
});

test('an approval shows, reads and merges each GitHub PR through the client its link gives (#1329)', async () => {
  const asked: string[] = [];
  const clientNamed = (name: string) => clientOf(async (_args, input) => {
    asked.push(`${name} ${input === undefined ? 'read' : 'write'}`);
    return JSON.stringify({ data: input === undefined ? { viewer: { login: 'ana' }, resource: fakeGh().pr } : { ok: true } });
  });
  const distro = clientNamed('distro');
  const host = clientNamed('host');
  const hosts = mergeHosts({
    github: (url) => (url.endsWith('/7') ? distro : host), gitlab: async () => undefined, log: fakeLog().log, notifyPrReview: () => undefined,
  });
  await hosts.shown('https://github.com/acme/app/pull/9');
  await hosts.shown('https://github.com/acme/app/pull/7');
  assert.equal((await hosts.merge('https://github.com/acme/app/pull/7', { method: 'squash', head: HEAD })).kind, 'merged');
  assert.deepEqual(asked, ['host read', 'distro read', 'distro read', 'distro write']);
});

test('the log tells a merge from its start to the stage\'s end, by the task\'s id and the PRs\' numbers only (#1352)', async () => {
  const f = fake();
  f.reads[TWO] = WAITING;
  assert.equal(await f.merger.finish(ACTIVITY, SEEN), undefined);
  await settled(f, () => lines(f)[1] === 'checks');
  await f.merger.readAll();
  f.reads[TWO] = READY;
  await f.merger.readAll();
  await settled(f, () => f.logged.length >= 5);
  assert.deepEqual(f.logged, [
    'INFO approval merge #1: started: PR #11, #12', 'INFO approval merge #1: PR #11 merged', 'INFO approval merge #1: PR #12 waits for its checks',
    'INFO approval merge #1: PR #12 merged', 'INFO approval merge #1: stage ended',
  ]);
  for (const word of ['Goal', 'https:', 'acme']) assert.ok(!f.logged.join('\n').includes(word), word);
});

test('a refusal is logged with its PR and a closed reason: a commit the press did not name, or the merge\'s own (#1352)', async () => {
  const unseen = fake();
  assert.equal((await unseen.merger.finish(ACTIVITY, { methods: {}, heads: { [ONE]: HEAD } }))?.status, 409);
  assert.deepEqual(unseen.logged, ['WARN approval merge #1: refused: PR #12 (unseen)']);
  const conflict = fake();
  conflict.reads[ONE] = { ...READY, mergeState: 'conflicts' };
  assert.equal(await conflict.merger.finish(ACTIVITY, SEEN), undefined);
  await settled(conflict, () => conflict.logged.length >= 2);
  assert.deepEqual(conflict.logged, ['INFO approval merge #1: started: PR #11, #12', 'WARN approval merge #1: refused: PR #11 (conflict)']);
});

test('an approval with nothing to merge writes no merge line (#1352)', async () => {
  const f = fake({ prs: [] });
  await f.merger.finish(ACTIVITY, SEEN);
  assert.deepEqual([stage(f), f.logged], ['Build', []]);
});
