import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGithubOn, type GithubClient, groupByMachine, machineOfPr } from '../src/github-on.js';
import { initialState } from '../src/orchestrator.js';
import type { ActivityRecord, Config, State, Task } from '../src/types.js';
import { fakeWsl } from './fake-machine.js';

const PR_URL = 'https://github.com/acme/web/pull/7';
const CONFIG = { comb: { workspaces: [{ name: 'here', machine: 'local' }, { name: 'linux', machine: 'wsl:Ubuntu' }], sources: [], commands: [] } } as unknown as Pick<Config, 'comb'>;
const task = (n: number, workspace: string): Task => ({
  item: { itemId: `board:${n}`, id: String(n), title: `T${n}`, body: '', url: '', source: 'board' }, stage: 'dev', boardColumn: 'Ready', auto: true, workspace,
});
const holds = (id: string, taskId: string, state: 'open' | 'merged' = 'open'): ActivityRecord => ({ id, taskIds: [taskId], sessions: [], prs: [{ url: PR_URL, state }] });
const stateOf = (over: Partial<State>): State => ({ ...initialState(0), tasks: [task(1, 'here'), task(2, 'linux')], ...over });

test('machineOfPr: the live activity\'s machine, whatever the PR\'s state, and local when it names none (#1329)', () => {
  const live = { id: 'A1', kind: 'task' as const, workspace: 'linux', machine: 'wsl:Ubuntu' };
  assert.equal(machineOfPr(stateOf({ activities: [live], activityRecords: [holds('A1', 'board:2', 'merged')] }), CONFIG, PR_URL), 'wsl:Ubuntu');
  assert.equal(machineOfPr(stateOf({ activities: [{ id: 'A1', kind: 'task', workspace: 'here' }], activityRecords: [holds('A1', 'board:1')] }), CONFIG, PR_URL), 'local');
  // frozen at its birth: the workspace may leave the config
  assert.equal(machineOfPr(stateOf({ activities: [{ ...live, workspace: 'gone' }], activityRecords: [holds('A1', 'board:2')] }), CONFIG, PR_URL), 'wsl:Ubuntu');
});

test('machineOfPr: a deleted activity\'s PR goes by its task\'s workspace, one with no record by the repository\'s, any other is local (#1329)', () => {
  assert.equal(machineOfPr(stateOf({ activityRecords: [holds('A1', 'board:2')] }), CONFIG, PR_URL, { workspace: 'here' }), 'wsl:Ubuntu');
  assert.equal(machineOfPr(stateOf({}), CONFIG, PR_URL, { workspace: 'linux' }), 'wsl:Ubuntu');
  assert.equal(machineOfPr(stateOf({}), CONFIG, PR_URL), 'local');
  assert.equal(machineOfPr(stateOf({}), CONFIG, PR_URL, { workspace: 'gone' }), 'local');
});

test('machineOfPr: of two records that hold a PR, the one with a live activity wins, then the first in the state\'s order (#1329)', () => {
  const both = [holds('A1', 'board:1'), holds('A2', 'board:2')];
  assert.equal(machineOfPr(stateOf({ activities: [{ id: 'A2', kind: 'task', workspace: 'linux', machine: 'wsl:Ubuntu' }], activityRecords: both }), CONFIG, PR_URL), 'wsl:Ubuntu');
  assert.equal(machineOfPr(stateOf({ activityRecords: both }), CONFIG, PR_URL), 'local');
});

test('groupByMachine keeps the groups in first-seen order and each one\'s urls in the order given (#1329)', () => {
  const on: Record<string, string> = { a: 'wsl:X', b: 'local', c: 'wsl:X', d: 'local' };
  assert.deepEqual(groupByMachine(['a', 'b', 'c', 'd'], (url) => on[url]), [['wsl:X', ['a', 'c']], ['local', ['b', 'd']]]);
  assert.deepEqual(groupByMachine([], () => 'local'), []);
});

test('createGithubOn answers local with the client it was given, and one client per distro, whose gh is the distro\'s (#1329)', async () => {
  const ran: string[][] = [];
  const machine = fakeWsl('Ubuntu', { exec: async (file, args) => { ran.push([file, ...args]); return { stdout: '{"data":{"ok":true}}' }; } });
  const refuse = async (): Promise<never> => assert.fail('the host\'s gh');
  const local: GithubClient = { gql: refuse, gqlJson: refuse, gh: refuse };
  const on = createGithubOn({ local, machineFor: () => machine });
  assert.equal(on('local'), local);
  assert.equal(on('wsl:Ubuntu'), on('wsl:Ubuntu'));
  assert.deepEqual(await on('wsl:Ubuntu').gql('query { ok }'), { ok: true });
  assert.deepEqual(await on('wsl:Ubuntu').gqlJson('mutation { ok }', {}), { ok: true });
  assert.deepEqual(ran, [['gh', 'api', 'graphql', '-f', 'query=query { ok }'], ['gh', 'api', 'graphql', '--input', '-']]);
});
