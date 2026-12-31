import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, workspaceByName } from '../src/config.js';
import type { Machine } from '../src/machine.js';
import { initialState } from '../src/orchestrator.js';
import { type ApplyPlan, planApply } from '../src/proposal-apply.js';
import { parseItems } from '../src/proposal-items.js';
import { type ProposalContext, stampProposal } from '../src/proposal.js';
import type { Refusal } from '../src/server-tasks.js';
import type { Variable } from '../src/template-variables.js';
import type { Config, Workspace, WorkspaceProposal } from '../src/types.js';
import { combConfig, workspacesAt } from './fakes.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';

// What an apply would write (#1408): the ticked items folded over the live config, or the one refusal that stops them all
const HIVE: Variable[] = [{ name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false }];
const BY = { id: 'p1', at: '2026-12-31T10:00:00.000Z', session: { runId: 'r1', activityId: 'local:app', agent: 'claude' } } as const;
const MEMORY = { name: 'memory', limit: 1, reservation: '1m' };
const SETUP = { kind: 'setup', value: 'RUN new' };
const FLAGS = { kind: 'variable', name: 'flags', value: 'always' };
const BAD_TIMEOUT = { kind: 'setupTimeout', value: 'soon' };

function configWith(app: Partial<Workspace> = {}): Config {
  const [base] = workspacesAt('/repo/app');
  return parseConfig(combConfig({ workspaces: [{ ...base, name: 'app', ...app }, { ...base, name: 'site', path: '/repo/site' }], stages: [{ name: 'dev', from: {} }] }));
}
// i1, i2… in the order sent
function proposalOf(config: Config, ...sent: object[]): WorkspaceProposal {
  const items = parseItems(sent.map((item) => ({ reason: { text: 'why', source: 'session' }, ...item })));
  if (!Array.isArray(items)) return assert.fail(items.message);
  return stampProposal(config, 'app', items, BY).proposal ?? assert.fail('no proposal');
}
// Every folder is its own git top level, but the ones in `gone`
const refusing = (gone: readonly string[]) => async (_file: string, args: string[]): Promise<{ stdout: string }> => {
  if (gone.some((path) => args.includes(path))) throw Object.assign(new Error('Command failed: git'), { stderr: 'fatal: not a git repository\n' });
  return { stdout: '' };
};
const hostWithout = (...gone: string[]): Machine => fakeMachine({ fs: { realpath: async (path: string) => path }, exec: refusing(gone) });
function contextOf(config: Config, over: Partial<ProposalContext> = {}): ProposalContext {
  const host = hostWithout();
  return { live: { config, state: initialState(0) }, workspace: 'app', hive: HIVE, machineFor: () => host, isStopped: async () => false, ...over };
}
const configOf = (plan: ApplyPlan): Config => ('config' in plan ? plan.config : assert.fail(plan.refusal.message));
const refusalOf = (plan: ApplyPlan): Refusal => ('refusal' in plan ? plan.refusal : assert.fail('not refused'));

test('the ticked items fold into one config the parser takes; the rest and the live config stay (#1408)', async () => {
  const config = configWith({ setup: 'RUN old' });
  const copy = structuredClone(config);
  const next = configOf(await planApply(contextOf(config), proposalOf(config, SETUP, { kind: 'teardown', value: 'RUN down' }, FLAGS), ['i3', 'i1', 'i1']));
  const app = workspaceByName(next, 'app');
  assert.deepEqual([app?.setup, app?.teardown, app?.variables], ['RUN new', undefined, { flags: 'always' }]);
  assert.deepEqual(parseConfig(next), next);
  assert.deepEqual(config, copy);
});

test('one refused item is named with the check\'s words, and the same request without it passes (#1408)', async () => {
  const config = configWith();
  const proposal = proposalOf(config, SETUP, BAD_TIMEOUT, FLAGS);
  const refusal = refusalOf(await planApply(contextOf(config), proposal, ['i1', 'i2', 'i3']));
  assert.deepEqual([refusal.status, refusal.code, refusal.item], [400, 'item_refused', 'i2']);
  assert.match(refusal.message, /setupTimeout" must be a timeout/);
  assert.equal(workspaceByName(configOf(await planApply(contextOf(config), proposal, ['i1', 'i3'])), 'app')?.setup, 'RUN new');
});

test('two items that pass alone and fail together: the later one in the proposal is named, whatever the request\'s order (#1408)', async () => {
  const config = configWith();
  const bringing = (name: string, limit: number): object => ({ kind: 'command', name, create: {}, value: { command: `pnpm ${name}`, semaphore: { ...MEMORY, limit } } });
  const proposal = proposalOf(config, bringing('types', 1), bringing('lint', 2));
  for (const id of ['i1', 'i2']) configOf(await planApply(contextOf(config), proposal, [id]));
  const refusal = refusalOf(await planApply(contextOf(config), proposal, ['i2', 'i1']));
  assert.deepEqual([refusal.code, refusal.item], ['item_refused', 'i2']);
  assert.match(refusal.message, /a semaphore "memory" already exists/);
});

test('a line naming a semaphore another item brings passes after it and is refused before it (#1408)', async () => {
  const config = configWith();
  const bringer = { kind: 'command', name: 'types', create: {}, value: { command: 'pnpm tsc', semaphore: MEMORY } };
  const byName = { kind: 'command', name: 'lint', create: {}, value: { command: 'pnpm lint', semaphore: 'memory' } };
  const next = configOf(await planApply(contextOf(config), proposalOf(config, bringer, byName), ['i1', 'i2']));
  assert.deepEqual([next.commandSemaphores, next.comb.commands.map((c) => c.impls[0]?.semaphore)], [[MEMORY], ['memory', 'memory']]);
  assert.equal(refusalOf(await planApply(contextOf(config), proposalOf(config, byName, bringer), ['i1', 'i2'])).item, 'i1');
});

test('an unknown id and an applied one are named as not pending (#1408)', async () => {
  const config = configWith();
  const proposal = proposalOf(config, SETUP, FLAGS);
  const half = { ...proposal, items: proposal.items.map((item) => (item.id === 'i1' ? { ...item, applied: true } : item)) };
  for (const id of ['i1', 'i9']) {
    const refusal = refusalOf(await planApply(contextOf(config), half, ['i2', id]));
    assert.deepEqual([refusal.status, refusal.code, refusal.item, refusal.message], [409, 'item_not_pending', id, `item ${id} is not pending`]);
  }
});

test('a workspace whose folder is gone is refused as the workspace\'s, naming no item (#1408)', async () => {
  const config = configWith();
  const gone = hostWithout('/repo/app');
  const refusal = refusalOf(await planApply(contextOf(config, { machineFor: () => gone }), proposalOf(config, SETUP), ['i1']));
  assert.deepEqual([refusal.status, refusal.code, refusal.item], [400, 'workspace_refused', undefined]);
  assert.match(refusal.message, /^\/repo\/app is not a git repository/);
});

test('an out-of-date item is applied (#1408)', async () => {
  const proposal = proposalOf(configWith({ setup: 'RUN old' }), SETUP);
  assert.equal(workspaceByName(configOf(await planApply(contextOf(configWith({ setup: 'RUN other' })), proposal, ['i1'])), 'app')?.setup, 'RUN new');
});

// app on a distro that is stopped until a call reaches it
function distroOf(over: { isDown?: () => boolean } = {}): { context: ProposalContext; config: Config; calls: string[] } {
  const calls: string[] = [];
  const answer = refusing(['/home/u/app/gone']);
  const distro = fakeWsl('X', { ...over, exec: async (file, args) => { calls.push(file); return answer(file, args); } });
  const config = configWith({ path: '/home/u/app', machine: 'wsl:X' });
  return { calls, config, context: contextOf(config, { machineFor: () => distro, isStopped: async (id) => id === 'wsl:X' }) };
}

test('a stopped distro is left asleep by a setup, and reached for a nested repo, whose wrong path is refused (#1408)', async () => {
  const { context, config, calls } = distroOf();
  const proposal = proposalOf(config, SETUP, { kind: 'nestedRepo', value: 'docs' }, { kind: 'nestedRepo', value: 'gone' });
  configOf(await planApply(context, proposal, ['i1']));
  assert.deepEqual(calls, []);
  assert.deepEqual(workspaceByName(configOf(await planApply(context, proposal, ['i1', 'i2'])), 'app')?.nestedRepos, ['docs']);
  assert.notEqual(calls.length, 0);
  const refusal = refusalOf(await planApply(context, proposal, ['i2', 'i3']));
  assert.deepEqual([refusal.code, refusal.item], ['item_refused', 'i3']);
  assert.match(refusal.message, /gone is not a git repository/);
});

test('a machine that cannot be reached refuses a nested repo as the workspace\'s problem, never written unchecked (#1408)', async () => {
  const { context, config } = distroOf({ isDown: () => true });
  const refusal = refusalOf(await planApply(context, proposalOf(config, { kind: 'nestedRepo', value: 'docs' }), ['i1']));
  assert.deepEqual([refusal.status, refusal.code, refusal.item], [400, 'workspace_refused', undefined]);
  assert.match(refusal.message, /wsl:X is unavailable/);
});
