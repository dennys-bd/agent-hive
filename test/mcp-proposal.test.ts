import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { localActivityId } from '../src/activities.js';
import { parseConfig } from '../src/config.js';
import type { RecordInput } from '../src/facts.js';
import { type McpDeps, UNKNOWN_WORKER_MESSAGE } from '../src/mcp-kit.js';
import { registerOptionalTools } from '../src/mcp-optional.js';
import { initialState } from '../src/orchestrator.js';
import { createProposalStore, type ProposalStore } from '../src/proposal-store.js';
import type { Config, OptionalTool, State, Task, Worker, Workspace } from '../src/types.js';
import { combConfig, fakeFacts, fakeLog, workspacesAt } from './fakes.js';
import { activityIdOf, withLocal, withWork } from './fixtures/work.js';
import { tempDir } from './temp-dir.js';

// hive_settings and hive_propose (#1407): a session reads its own workspace's settings and proposes changes; nothing here writes the config
const ITEM_ID = 'gh:I7';
const TASK: Task = { item: { itemId: ITEM_ID, id: '7', title: 'Task 7', body: '', url: 'https://github.com/acme/r/issues/7', source: 'gh' }, stage: 'dev', boardColumn: 'Ready', auto: true, workspace: 'app' };
const STAGE: Worker = { id: 'w1', runId: 'p1', status: 'working', activityId: activityIdOf(ITEM_ID), agent: 'claude', sessionId: 's1' };
const LOCAL: Worker = { id: 'w1', runId: 'p1', status: 'working', activityId: localActivityId('app'), agent: 'codex', freeSession: true };
const reason = { text: 'the lockfile', source: { file: 'pnpm-lock.yaml' } };
const SETUP = { kind: 'setup', value: 'RUN pnpm install', reason };

function configWith(app: Partial<Workspace> = {}, off: OptionalTool[] = []): Config {
  const [base] = workspacesAt('/repo/app');
  const workspaces = [{ ...base, name: 'app', ...app }, { ...base, name: 'site', path: '/repo/site' }];
  return parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }], mcp: { off, servers: [] } }));
}
const withoutApp = (config: Config): Config => ({ ...config, comb: { ...config.comb, workspaces: config.comb.workspaces.filter((w) => w.name !== 'app') } });

interface Options { worker?: Worker; header?: string; config?: Config; isGoneBySave?: boolean; whileRead?: (config: Config) => Config }
interface Rig { client: Client; store: ProposalStore; records: RecordInput[]; config(): Config; drop(): void }

async function rig(t: TestContext, { worker = STAGE, header = 'p1', config: first = configWith(), isGoneBySave = false, whileRead }: Options = {}): Promise<Rig> {
  let config = first;
  const drop = (): void => { config = withoutApp(config); };
  const state: State = withLocal(withWork({ ...initialState(1), workspaces: ['app', 'site'], tasks: [TASK], workers: [worker] }, ITEM_ID), 'app');
  const store = createProposalStore({ home: await tempDir(t, 'home-'), log: fakeLog().log, isLive: (name) => config.comb.workspaces.some((w) => w.name === name), notify: () => undefined });
  const { facts, records } = fakeFacts();
  const proposals: McpDeps['proposals'] = { read: async (name) => { if (whileRead) config = whileRead(config); return store.read(name); }, save: async (name, proposal) => { if (isGoneBySave) drop(); return store.save(name, proposal); } };
  const deps = { live: () => ({ state, config, sources: new Map() }), facts, proposals, hiveVariables: [] } as unknown as McpDeps; // what the two tools read
  const server = new McpServer({ name: 'hive', version: '0.0.0' });
  registerOptionalTools(server, deps, header, config.mcp.off, false);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'hive-test', version: '0.0.0' });
  await client.connect(clientSide);
  t.after(async () => { await client.close(); await server.close(); });
  return { client, store, records, config: () => config, drop };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const [first] = result.content;
  return { text: first?.type === 'text' ? first.text : '', isError: result.isError === true };
}
const propose = (client: Client, ...items: unknown[]): Promise<{ text: string; isError: boolean }> => call(client, 'hive_propose', { items });

for (const [who, worker] of [['a stage run', STAGE], ['a free session', { ...STAGE, freeSession: true }], ['a local session', LOCAL]] as const) {
  test(`hive_settings answers ${who} with its own workspace's settings and the pending items (#1407)`, async (t) => {
    const { client } = await rig(t, { worker, config: configWith({ setup: 'RUN old', env: { TOKEN: 'hidden-value' } }) });
    await propose(client, SETUP);
    const { text, isError } = await call(client, 'hive_settings');
    assert.equal(isError, false);
    assert.doesNotMatch(text, /hidden-value/);
    const { workspace, setup, env, pending } = JSON.parse(text) as Record<string, unknown>;
    assert.deepEqual([workspace, setup, env], ['app', 'RUN old', ['TOKEN']]);
    assert.deepEqual((pending as { items: unknown[] }).items, [SETUP]);
  });
}

test('hive_propose stores the items with today\'s value and the session on them, names what is already set, and leaves the config alone (#1407)', async (t) => {
  const { client, store, config } = await rig(t, { config: configWith({ setup: 'RUN old', baseBranch: 'main' }) });
  const before = structuredClone(config());
  const { text, isError } = await propose(client, { kind: 'baseBranch', value: 'main', reason }, SETUP, { kind: 'variable', name: 'lang', value: 'pt', reason });
  assert.deepEqual([JSON.parse(text), isError], [{ saved: 2, alreadySet: [{ index: 0, kind: 'baseBranch' }] }, false]);
  const { proposal } = await store.read('app');
  assert.deepEqual(proposal?.items, [{ ...SETUP, id: 'i1', was: 'RUN old', applied: false }, { kind: 'variable', name: 'lang', value: 'pt', reason, id: 'i2', applied: false }]);
  assert.deepEqual(proposal?.session, { runId: 'p1', activityId: activityIdOf(ITEM_ID), agent: 'claude', sessionId: 's1' });
  assert.ok(proposal?.id);
  assert.deepEqual(config(), before);
  assert.deepEqual(await store.read('site'), {});
});

test('hive_propose stores items that reach the whole Hive, and hive_settings answers them as they were sent (#1406)', async (t) => {
  const { client } = await rig(t);
  const items = [
    { kind: 'command', name: 'test', create: { menu: true }, value: { command: 'pnpm test', semaphore: { name: 'heavy', limit: 1, reservation: '10m' } }, reason },
    { kind: 'formatter', language: 'typescript', tool: 'biome', value: { args: ['--write'] }, reason },
  ];
  assert.deepEqual(JSON.parse((await propose(client, ...items)).text), { saved: 2, alreadySet: [] });
  assert.deepEqual((JSON.parse((await call(client, 'hive_settings')).text) as { pending: { items: unknown[] } }).pending.items, items);
});

test('hive_propose takes a session whose agent has not named it yet (#1407)', async (t) => {
  const { client, store } = await rig(t, { worker: LOCAL });
  assert.equal((await propose(client, SETUP)).isError, false);
  assert.deepEqual((await store.read('app')).proposal?.session, { runId: 'p1', activityId: localActivityId('app'), agent: 'codex' });
});

test('a list already set whole leaves no proposal and no ask, and names a variable by its name (#1407)', async (t) => {
  const { client, store } = await rig(t, { config: configWith({ variables: { lang: 'pt' } }) });
  await store.ask('app', { at: '2026-12-31T10:00:00.000Z', session: { runId: 'r0', activityId: localActivityId('app'), agent: 'claude' } });
  assert.deepEqual(JSON.parse((await propose(client, { kind: 'variable', name: 'lang', value: 'pt', reason })).text), { saved: 0, alreadySet: [{ index: 0, kind: 'variable', name: 'lang' }] });
  assert.deepEqual(await store.read('app'), {});
});

test('a malformed item, an unknown kind and an env key are refused with the index and the cause; the pending proposal stays and no record holds a value (#1407)', async (t) => {
  const { client, store, records } = await rig(t);
  await propose(client, SETUP);
  const before = await store.read('app');
  const refused = [
    [{ kind: 'teardown', value: ' ', reason }, /^items\[1\]: value: must not be blank$/], [{ kind: 'colour', value: 'hidden-value', reason }, /^items\[1\]: unknown kind "colour"/],
    [{ kind: 'teardown', value: 'RUN hidden-value', reason, env: { A: 'hidden-value' } }, /^items\[1\]: .*env/],
  ] as const;
  for (const [item, cause] of refused) {
    const { text, isError } = await propose(client, SETUP, item);
    assert.equal(isError, true);
    assert.match(text, cause);
    assert.doesNotMatch(text, /hidden-value/);
  }
  assert.deepEqual(await propose(client), { text: 'items must be a list of 1 to 50 items', isError: true });
  assert.deepEqual(await store.read('app'), before);
  assert.deepEqual(records.map((r) => (r.event === 'mcp.call' ? [r.tool, r.outcome, r.reason] : [])), [['hive_propose', 'ok', undefined], ...Array.from({ length: 4 }, () => ['hive_propose', 'refused', 'bad_proposal'])]);
  assert.doesNotMatch(JSON.stringify(records), /hidden-value|pnpm install/);
});

test('an unknown caller, and one whose workspace left, are refused by both tools (#1407)', async (t) => {
  const unknown = { text: UNKNOWN_WORKER_MESSAGE, isError: true };
  const ghost = await rig(t, { header: 'nope' });
  const left = await rig(t);
  left.drop();
  for (const { client, store } of [ghost, left]) {
    assert.deepEqual(await call(client, 'hive_settings'), unknown);
    assert.deepEqual(await propose(client, SETUP), unknown);
    assert.deepEqual(await store.read('app'), {});
  }
});

test('a workspace that leaves while the proposal is saved is refused, never answered as saved (#1407)', async (t) => {
  const { client, store } = await rig(t, { isGoneBySave: true });
  assert.deepEqual(await propose(client, SETUP), { text: UNKNOWN_WORKER_MESSAGE, isError: true });
  assert.deepEqual(await store.read('app'), {});
});

test('hive_settings answers the config as it is after the file was read, and refuses when the workspace left meanwhile (#1407)', async (t) => {
  const changed = await rig(t, { config: configWith({ setup: 'RUN old' }), whileRead: () => configWith({ setup: 'RUN new' }) });
  assert.equal((JSON.parse((await call(changed.client, 'hive_settings')).text) as { setup?: string }).setup, 'RUN new');
  const left = await rig(t, { whileRead: withoutApp });
  assert.deepEqual(await call(left.client, 'hive_settings'), { text: UNKNOWN_WORKER_MESSAGE, isError: true });
});

test('tools/list shows the shape of an item, and lacks a tool turned off (#1407)', async (t) => {
  const { tools } = await (await rig(t)).client.listTools();
  const schema = JSON.stringify(tools.find((tool) => tool.name === 'hive_propose')?.inputSchema);
  for (const kind of ['setup', 'variable', 'command', 'semaphore', 'formatter', 'checker', 'languageServer']) assert.ok(schema.includes(`"const":"${kind}"`), kind);
  for (const off of ['hive_settings', 'hive_propose'] as const) {
    const names = (await (await rig(t, { config: configWith({}, [off]) })).client.listTools()).tools.map((tool) => tool.name);
    assert.deepEqual([names.includes(off), names.includes('hive_task')], [false, true]);
  }
});
