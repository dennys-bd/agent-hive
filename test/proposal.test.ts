import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseConfig } from '../src/config.js';
import type { MachineFor } from '../src/machine.js';
import { initialState } from '../src/orchestrator.js';
import { applyItem, parseItems } from '../src/proposal-items.js';
import { type ProposalContext, shown, stampProposal } from '../src/proposal.js';
import { isProblem } from '../src/reason.js';
import type { Variable } from '../src/template-variables.js';
import type { Config, ProposedItem, ShownItem, WorkspaceProposal, Workspace } from '../src/types.js';
import { combConfig, workspacesAt } from './fakes.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

// A proposal over today's config (#1405): what a save stamps and drops, and what the page is told of each item
const HIVE: Variable[] = [{ name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false }];
const BY = { id: 'p1', at: '2026-12-30T10:00:00.000Z', session: { runId: 'r1', activityId: 'local:app', agent: 'claude' } } as const;

function items(...sent: object[]): ProposedItem[] {
  const parsed = parseItems(sent.map((item) => ({ reason: { text: 'why', source: 'session' }, ...item })));
  return Array.isArray(parsed) ? parsed : assert.fail(parsed.message);
}
function configWith(app: Partial<Workspace> = {}, rest: Partial<Config> = {}): Config {
  const [base] = workspacesAt('/repo/app');
  const workspaces = [{ ...base, name: 'app', ...app }, { ...base, name: 'site', path: '/repo/site' }];
  return { ...parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }] })), ...rest };
}
const samePath = async (path: string): Promise<string> => path;
// Every folder is its own git top level, but the ones in `gone`
const hostWithout = (...gone: string[]): ReturnType<MachineFor> => fakeMachine({
  fs: { realpath: samePath },
  exec: async (_file, args) => {
    if (gone.some((path) => args.includes(path))) throw Object.assign(new Error('Command failed: git'), { stderr: 'fatal: not a git repository\n' });
    return { stdout: '' };
  },
});
const contextOf = (config: Config, over: Partial<ProposalContext> = {}): ProposalContext => {
  const host = hostWithout();
  return { live: { config, state: initialState(0) }, workspace: 'app', hive: HIVE, machineFor: () => host, isStopped: async () => false, ...over };
};
function proposalOf(config: Config, ...sent: object[]): WorkspaceProposal {
  return stampProposal(config, 'app', items(...sent), BY).proposal ?? assert.fail('no proposal');
}
async function showOne(config: Config, sent: object, over: Partial<ProposalContext> = {}): Promise<ShownItem> {
  return (await shown(contextOf(config, over), proposalOf(config, sent))).items[0];
}

test('stampProposal keeps what differs with today\'s value on it, and names what is already set by its place in the list (#1405)', () => {
  const config = configWith({ setup: 'RUN old', baseBranch: 'main', variables: { flags: null } });
  const sent = items({ kind: 'baseBranch', value: 'main' }, { kind: 'setup', value: 'RUN new' }, { kind: 'teardown', value: 'RUN down' }, { kind: 'variable', name: 'flags', value: 'none' });
  const { proposal, dropped } = stampProposal(config, 'app', sent, BY);
  assert.deepEqual(dropped, [{ index: 0, item: sent[0] }]);
  assert.deepEqual(proposal, {
    ...BY, items: [{ ...sent[1], id: 'i1', was: 'RUN old', applied: false }, { ...sent[2], id: 'i2', applied: false }, { ...sent[3], id: 'i3', was: null, applied: false }],
  });
});

test('stampProposal tells a variable\'s null from no value, and answers no proposal when nothing is left (#1405)', () => {
  const nothing = items({ kind: 'variable', name: 'flags', value: null });
  assert.equal(stampProposal(configWith(), 'app', nothing, BY).proposal?.items.length, 1, 'no value today: null is a change');
  assert.deepEqual(stampProposal(configWith({ variables: { flags: null } }), 'app', nothing, BY), { dropped: [{ index: 0, item: nothing[0] }] });
});

test('shown tells today\'s value and marks an item out of date once the workspace\'s own value changed, not the global one (#1405)', async () => {
  const before = configWith({ setup: 'RUN old' });
  const proposal = proposalOf(before, { kind: 'setup', value: 'RUN new' }, { kind: 'variable', name: 'flags', value: 'always' });
  const same = await shown(contextOf({ ...before, variables: { flags: 'none' } }), proposal);
  assert.deepEqual([same.id, same.at, same.session], [BY.id, BY.at, BY.session]);
  assert.deepEqual(same.items, [
    { ...proposal.items[0], today: 'RUN old', isOutOfDate: false, affects: [] }, { ...proposal.items[1], isOutOfDate: false, affects: [] },
  ], 'valid: no refusal key; no value: no today key');
  const after = await shown(contextOf(configWith({ setup: 'RUN other', variables: { flags: 'none' } })), proposal);
  assert.deepEqual(after.items.map((i) => [i.today, i.isOutOfDate, i.refusal]), [['RUN other', true, undefined], ['none', true, undefined]]);
});

test('shown gives the save\'s own words for an item it would refuse (#1405)', async () => {
  const cases: [object, RegExp, Partial<Workspace>?][] = [
    [{ kind: 'setupTimeout', value: 'soon' }, /setupTimeout" must be a timeout/],
    [{ kind: 'baseBranch', value: '--upload-pack=x' }, /baseBranch" must be a branch name/],
    [{ kind: 'setup', value: 'RUN ok\nFLY away' }, /^app: line 2: unknown instruction FLY/],
    [{ kind: 'nestedRepo', value: 'docs' }, /which nestedRepos lists/, { notNestedRepos: ['docs'] }],
    [{ kind: 'variable', name: 'flags', value: 'sometimes' }, /^workspaces\.app must be one of none, always$/],
    [{ kind: 'variable', name: 'nobody', value: 'x' }, /^no variable nobody$/],
  ];
  for (const [sent, words, app] of cases) assert.match((await showOne(configWith(app), sent)).refusal ?? 'valid', words, JSON.stringify(sent));
});

test('shown refuses a nested repo that is not a git top level, and takes one that is (#1405)', async (t) => {
  const run = promisify(execFile);
  const repo = await realpath(await tempDir(t, 'outer-'));
  await run('git', ['-C', repo, 'init', '--quiet']);
  await writeFile(join(repo, '.gitignore'), 'docs/\n');
  await run('git', ['-C', repo, 'init', '--quiet', 'docs']);
  await mkdir(join(repo, 'docs', 'agent'));
  const machine = fakeMachine({ exec: run });
  const over = { machineFor: () => machine };
  assert.match((await showOne(configWith({ path: repo }), { kind: 'nestedRepo', value: 'docs/agent' }, over)).refusal ?? 'valid', /not a git repository's top level · the top level is docs/);
  assert.equal((await showOne(configWith({ path: repo }), { kind: 'nestedRepo', value: 'docs' }, over)).refusal, undefined);
});

test('a setup that is broken today does not refuse the item that fixes it (#1405)', async () => {
  assert.equal((await showOne(configWith({ setup: 'FLY away' }), { kind: 'setup', value: 'RUN ok' })).refusal, undefined);
});

test('another workspace\'s missing folder refuses no item; this one\'s refuses every pending item (#1405)', async () => {
  const config = configWith();
  const sent = [{ kind: 'setup', value: 'RUN x' }, { kind: 'baseBranch', value: 'main' }];
  const refusals = async (machine: ReturnType<MachineFor>): Promise<(string | undefined)[]> =>
    (await shown(contextOf(config, { machineFor: () => machine }), proposalOf(config, ...sent))).items.map((i) => i.refusal);
  assert.deepEqual(await refusals(hostWithout('/repo/site')), [undefined, undefined]);
  for (const refusal of await refusals(hostWithout('/repo/app'))) assert.match(refusal ?? 'valid', /^\/repo\/app is not a git repository/);
});

test('a stopped distro is never called, and what only it could check reads valid (#1405)', async () => {
  const calls: string[] = [];
  const called = (name: string) => async (): Promise<never> => { calls.push(name); throw new Error(name); };
  const distro = fakeWsl('X', { exec: called('exec'), fs: { stat: called('stat'), realpath: called('realpath') } });
  const config = configWith({ path: '/home/u/app', machine: 'wsl:X' });
  const over: Partial<ProposalContext> = { machineFor: () => distro, isStopped: async (id) => id === 'wsl:X' };
  assert.equal((await showOne(config, { kind: 'nestedRepo', value: 'docs' }, over)).refusal, undefined);
  assert.match((await showOne(config, { kind: 'setupTimeout', value: 'soon' }, over)).refusal ?? 'valid', /must be a timeout/, 'what needs no machine is still checked');
  assert.deepEqual(calls, []);
});

test('an applied item is neither checked nor out of date (#1405)', async () => {
  const before = configWith({ setup: 'RUN old' });
  const proposal = proposalOf(before, { kind: 'setup', value: 'RUN new' });
  const applied = { ...proposal, items: proposal.items.map((item) => ({ ...item, applied: true })) };
  const next = applyItem(before, 'app', proposal.items[0]);
  const config = isProblem(next) ? assert.fail(next.key) : next;
  const gone = hostWithout('/repo/app');
  const [item] = (await shown(contextOf(config, { machineFor: () => gone }), applied)).items;
  assert.deepEqual([item.today, item.isOutOfDate, item.refusal], ['RUN new', false, undefined]);
});

// app and site over the commands and semaphores of `rest` (#1406)
function sharedConfig(rest: Record<string, unknown> = {}): Config {
  const { workspaces } = configWith().comb;
  return parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }], ...rest }));
}
const MEMORY = { name: 'memory', limit: 1, reservation: '1m' };
const TYPES = { name: 'types', menu: true, env: {}, impls: [{ workspace: 'site', command: 'tsc', semaphore: 'memory' }] };

test('shown gives the reason for a command or a semaphore that cannot be applied (#1406)', async () => {
  const config = sharedConfig({ commands: [TYPES], commandSemaphores: [MEMORY] });
  const cases: [object, RegExp][] = [
    [{ kind: 'command', name: 'gone', value: { command: 'x' } }, /^there is no command "gone"$/],
    [{ kind: 'command', name: 'types', value: { command: 'x', semaphore: 'gone' } }, /semaphore" must name a semaphore of commandSemaphores/],
    [{ kind: 'command', name: 'e2e', create: { timeout: 'soon' }, value: { command: 'x' } }, /timeout" must be a timeout/],
    [{ kind: 'semaphore', name: 'gone', value: { limit: 2 } }, /^there is no semaphore "gone"$/],
    [{ kind: 'semaphore', name: 'memory', value: { limit: 0 } }, /commandSemaphores\[0\]\.limit" must be an integer of 1 or more/],
  ];
  for (const [sent, words] of cases) assert.match((await showOne(config, sent)).refusal ?? 'valid', words, JSON.stringify(sent));
});

test('a new command whose name was taken after the proposal is shown invalid; before that it is valid and reaches no one (#1406)', async () => {
  const before = sharedConfig();
  const proposal = proposalOf(before, { kind: 'command', name: 'types', create: {}, value: { command: 'pnpm tsc', semaphore: MEMORY } });
  const [valid] = (await shown(contextOf(before), proposal)).items;
  assert.deepEqual([valid.refusal, valid.affects, valid.isOutOfDate], [undefined, [], false]);
  const [taken] = (await shown(contextOf(sharedConfig({ commands: [TYPES], commandSemaphores: [MEMORY] })), proposal)).items;
  assert.equal(taken.refusal, 'a command "types" already exists');
});

test('a semaphore item is out of date by the key it names alone, and still names the others once applied (#1406)', async () => {
  const withSemaphore = (over: object): Config => sharedConfig({ commands: [TYPES], commandSemaphores: [{ ...MEMORY, ...over }] });
  const proposal = proposalOf(withSemaphore({}), { kind: 'semaphore', name: 'memory', value: { limit: 2 } });
  assert.deepEqual(proposal.items[0].was, { limit: 1 });
  const read = async (config: Config, isApplied = false): Promise<ShownItem> =>
    (await shown(contextOf(config), { ...proposal, items: proposal.items.map((item) => ({ ...item, applied: isApplied })) })).items[0];
  assert.equal((await read(withSemaphore({ reservation: '5m' }))).isOutOfDate, false);
  assert.equal((await read(withSemaphore({ limit: 3 }))).isOutOfDate, true);
  assert.deepEqual((await read(withSemaphore({ limit: 2 }), true)).affects, [{ workspace: 'site', reach: { kind: 'commands', names: ['types'] } }]);
});

test('stampProposal drops a command and a semaphore that are already as proposed (#1406)', () => {
  const config = sharedConfig({ commands: [{ ...TYPES, impls: [{ workspace: 'app', command: 'tsc', semaphore: 'memory' }] }], commandSemaphores: [MEMORY] });
  const sent = items({ kind: 'command', name: 'types', value: { command: 'tsc', semaphore: MEMORY } }, { kind: 'semaphore', name: 'memory', value: { limit: 1 } });
  assert.deepEqual(stampProposal(config, 'app', sent, BY), { dropped: sent.map((item, index) => ({ index, item })) });
});
