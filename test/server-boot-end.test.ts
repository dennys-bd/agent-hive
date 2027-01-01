import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseConfig } from '../src/config.js';
import { initialState } from '../src/orchestrator.js';
import { createServer, type HiveServer } from '../src/server.js';
import { createSources } from '../src/source.js';
import { saveState } from '../src/state-store.js';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, END, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS } from '../src/types.js';
import type { SettingsBody, Source, SourceSpec, Stage, State, Task, Transition } from '../src/types.js';
import { HOUR_MS } from '../src/usage.js';
import { AUTH, combConfig, fakeSourceFactory, fakeSpawn, GITHUB_ENTRY, SOURCE, tempHive, WORKSPACE, workspacesAt, withToplevel } from './fakes.js';
import { flowed, mainFlows } from './fixtures/main-flow.js';
import { hiveFetch, SECRET } from './secret-client.js';

// #1429: every reduction runs the epic pass, so an event reduced before the boot event took the due epics to the end and the boot dropped their
// mark: the first one's archive went through, the others' were skipped
const BUILD: Stage = { name: 'Build', from: { [SOURCE]: ['Ready'] }, prompt: '/build {url}' };
const DONE: Stage = { name: 'Done', from: { [SOURCE]: ['Done'] }, action: 'deleteActivity', after: '12h' };
const FLOW: Transition[] = [
  { from: 'Build', to: 'Done', when: 'done' },
  { from: 'Done', to: END, when: 'done', sources: { [SOURCE]: [{ type: 'archive' }] } },
];
const ENTRY = { ...GITHUB_ENTRY, switchAt: 'Build' };
const ARCHIVED = ['E1 archive', 'E2 archive', 'E3 archive'];

// An epic due for 13 hours and its one child, which entered Done just now. Out of the listing, so state.json keeps the whole item: with no read
// model to hydrate from, a listed one would come back without its epic stamp
function epicPair(n: number): Task[] {
  const at = (ms: number): Pick<Task, 'stage' | 'boardColumn' | 'auto' | 'workspace' | 'outOfListing' | 'enteredAt'> =>
    ({ stage: 'Done', boardColumn: 'Done', auto: true, workspace: WORKSPACE, outOfListing: 'filter', enteredAt: new Date(Date.now() - ms).toISOString() });
  const item = (id: string): Task['item'] => ({ itemId: `${SOURCE}:${id}`, id, title: id, body: '', url: `https://github.com/acme/r/issues/${id}`, source: SOURCE });
  return [
    { ...at(13 * HOUR_MS), item: { ...item(`E${n}`), children: [`${SOURCE}:C${n}`], epic: { follows: 'behind', switchAt: 'Build', deleteActivity: false } } },
    { ...at(0), item: { ...item(`C${n}`), parent: `${SOURCE}:E${n}` } },
  ];
}
const dueEpics = (): State => ({ ...initialState(0), ...flowed([BUILD, DONE], FLOW), workspaces: [WORKSPACE], syncs: { [SOURCE]: {} }, tasks: [1, 2, 3].flatMap(epicPair) });
const epicsOf = (server: HiveServer): Task[] => (server.getState()?.tasks ?? []).filter((c) => c.item.epic !== undefined);
const errorsOf = (server: HiveServer): string[] => (server.getState()?.activities ?? []).flatMap((a) => (a.error === undefined ? [] : [a.error]));

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not met in time');
}

// As hive.ts starts it: the saved config and State, then listen(), then boot()
async function startSaved(t: TestContext, factory: (spec: SourceSpec) => Source): Promise<{ server: HiveServer; state: State }> {
  const { home, repo } = await tempHive(t);
  const config = parseConfig(combConfig({ sources: [ENTRY], path: repo, stages: [BUILD, DONE], transitions: FLOW }));
  const state = dueEpics();
  const server = createServer({ secret: SECRET, home, sourceFactory: factory, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })), runtime: { config, sources: createSources(config, factory) }, state });
  t.after(() => server.close());
  await server.listen(0);
  return { server, state };
}

test('started with its config and State, each epic due while the Hive was off is archived once and leaves (#1429)', async (t) => {
  const { factory, applied } = fakeSourceFactory();
  const { server, state } = await startSaved(t, factory);
  assert.deepEqual(epicsOf(server).map((c) => c.leaving), [undefined, undefined, undefined], 'nothing reduced before boot()');
  await server.boot(state);
  await waitFor(() => epicsOf(server).length === 0);
  assert.deepEqual([applied, errorsOf(server)], [ARCHIVED, []]);
});

const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [ENTRY], flows: mainFlows([BUILD, DONE], FLOW),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} },
  commands: [], commandSemaphores: [],
};

test('booted by the first Settings save, each due epic is archived once and leaves (#1429)', async (t) => {
  const { home, repo } = await tempHive(t);
  await saveState(home, dueEpics());
  const { factory, applied } = fakeSourceFactory();
  const server = createServer({ secret: SECRET, home, sourceFactory: factory, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })) });
  t.after(() => server.close());
  const port = await server.listen(0);
  const saved = await hiveFetch(`http://127.0.0.1:${port}/settings`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify({ ...BODY, workspaces: workspacesAt(repo) }),
  });
  assert.equal(saved.status, 200);
  await waitFor(() => epicsOf(server).length === 0);
  assert.deepEqual([applied, errorsOf(server)], [ARCHIVED, []]);
});

test('boot resolves while an end still waits for its source (#1429)', async (t) => {
  let release = (): void => {};
  const answered = new Promise<void>((resolve) => { release = resolve; });
  const { factory } = fakeSourceFactory();
  const { server, state } = await startSaved(t, (spec) => ({ ...factory(spec), apply: () => answered }));
  const first = await Promise.race([server.boot(state).then(() => 'booted'), sleep(2000, 'still waiting')]);
  release();
  assert.equal(first, 'booted');
  await waitFor(() => epicsOf(server).length === 0);
});
