import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { movedStages, nestedRefusal, renamedRules, renamedSwitchAt, configFrom, stageMovesOf, stageRenamesOf, strandedMessage, strandedTasks, workspaceRenamesRefusal, workspacesRefusal } from '../src/settings-save.js';
import { AGENT_TIERS_DEFAULT, CLEAN_EXPERIMENT_DEFAULTS } from '../src/types.js';
import type { AccountsConfig, Flow, SourceConfig, Stage, State, Task, Workspace } from '../src/types.js';
import { CONFIG_FILE, parseConfig } from '../src/config.js';
import type { MachineFor } from '../src/machine.js';
import { NOT_SUPPORTED, unavailableMachine } from '../src/machines.js';
import { initialState } from '../src/orchestrator.js';
import { combConfig, GITHUB_ENTRY, workspacesAt } from './fakes.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

const SAVED: Stage[] = [{ name: 'spec', from: {} }, { name: 'dev', from: {} }, { name: 'qa', from: {} }];
const NEXT: Stage[] = [{ name: 'Spec', from: {} }, { name: 'build', from: {} }, { name: 'qa', from: {} }];

test('stageRenamesOf takes a map of saved stages onto sent ones, drops a stage renamed to itself, and refuses the rest with the reason (#861)', () => {
  assert.deepEqual(stageRenamesOf({ spec: 'Spec', dev: 'build', qa: 'qa' }, SAVED, NEXT), { spec: 'Spec', dev: 'build' });
  assert.deepEqual(stageRenamesOf(undefined, SAVED, NEXT), {}, 'an omitted map renames nothing');
  assert.throws(() => stageRenamesOf({ nope: 'Spec' }, SAVED, NEXT), { message: 'Unknown stage to rename: "nope"' });
  assert.throws(() => stageRenamesOf({ spec: 'gone' }, SAVED, NEXT), { message: 'Renamed stage "gone" is not in the new stages' });
  assert.throws(() => stageRenamesOf({ spec: 'Spec', dev: 'Spec' }, SAVED, NEXT), { message: 'Two stages renamed to "Spec"' });
  assert.throws(() => stageRenamesOf(['spec'], SAVED, NEXT), { message: 'stageRenames must map stage names to stage names' });
  assert.deepEqual(movedStages({ spec: 'Spec', qa: 'qa' }), { spec: 'Spec' });
});

test('what the saved file names by a stage follows a rename: each usage rule\'s stage and each source\'s switchAt, once per value (#861)', () => {
  assert.deepEqual(renamedRules([{ source: 'hour', percent: 50, maxWorkers: 1, stage: 'dev' }, { source: 'day', percent: 90, signal: 'red' }], { dev: 'build' }),
    [{ source: 'hour', percent: 50, maxWorkers: 1, stage: 'build' }, { source: 'day', percent: 90, signal: 'red' }]);
  const source: SourceConfig = { ...GITHUB_ENTRY, switchAt: 'spec' };
  assert.deepEqual(renamedSwitchAt([source], { spec: 'Spec', dev: 'spec' })?.map((s) => s.switchAt), ['Spec'], 'one pass: a chain never renames twice');
});

test('nestedRefusal names the workspace, the nested path and the cause with its fix; nested repos that pass refuse nothing (#653)', async (t) => {
  const run = promisify(execFile);
  const repo = await realpath(await tempDir(t, 'outer-'));
  await run('git', ['-C', repo, 'init', '--quiet']);
  await writeFile(join(repo, '.gitignore'), 'docs/\n');
  await run('git', ['-C', repo, 'init', '--quiet', 'docs']);
  await mkdir(join(repo, 'docs', 'agent'));
  const config = (nestedRepos: string[]) => ({ comb: { workspaces: [{ ...workspacesAt(repo)[0], nestedRepos }] } });
  const onHost = (): ReturnType<MachineFor> => fakeMachine({ exec: run });
  assert.equal(await nestedRefusal(config(['docs']), onHost), undefined);
  assert.deepEqual(await nestedRefusal(config(['docs', 'docs/agent']), onHost), {
    status: 400, message: "hive: nested repo docs/agent: docs/agent is not a git repository's top level · the top level is docs · use docs",
  });
});

// #932: workspaces on a fake host and a fake distro; no folder exists, so each realpath answers the path as given, less a trailing slash
const at = (name: string, path: string, machine: string): Workspace => ({ ...workspacesAt(path)[0], name, machine });
const configOf = (workspaces: Workspace[]) => parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }] }));
const slashless = async (path: string): Promise<string> => path.replace(/\/$/, '');
const host = fakeMachine({ fs: { realpath: slashless } });

test('a save with no workspace is taken: configFrom parses it over the saved file and workspacesRefusal refuses nothing (#657)', async (t) => {
  const home = await tempDir(t, 'save-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ stages: [{ name: 'dev', from: {} }] })));
  const next = await configFrom(home, { prefix: 'HIVE', workspaces: [] });
  assert.deepEqual(next.comb.workspaces, []);
  assert.equal(await workspacesRefusal(next, () => host), undefined);
});

test('workspacesRefusal checks each folder on its own machine: one folder on two machines is no pair, and the distro\'s git names its problem (#932)', async () => {
  const distro = fakeWsl('X', { fs: { realpath: slashless } });
  const machineFor: MachineFor = (w) => (w.machine === 'wsl:X' ? distro : host);
  assert.equal(await workspacesRefusal(configOf([at('hive', '/home/u/r', 'local'), at('site', '/home/u/r/', 'wsl:X')]), machineFor), undefined);
  assert.deepEqual(await workspacesRefusal(configOf([at('hive', '/home/u/r', 'local'), at('site', '/home/u/r/', 'local')]), machineFor),
    { status: 400, message: 'workspaces hive and site point at the same folder' }, 'the same two paths on one machine are the pair');
  const broken = fakeWsl('X', { exec: async () => { throw Object.assign(new Error('Command failed: git'), { stderr: 'fatal: not a git repository\n' }); } });
  const refused = await workspacesRefusal(configOf([at('site', '/home/u/r', 'wsl:X')]), () => broken);
  assert.equal(refused?.status, 400);
  assert.match(refused?.message ?? '', /^\/home\/u\/r is not a git repository/);
});

test('a workspace on an unavailable machine is skipped when the save keeps it unchanged, and is the 409 when the save adds or changes it (#932)', async () => {
  const down = unavailableMachine('wsl:Y', NOT_SUPPORTED);
  const machineFor: MachineFor = (w) => (w.machine === 'wsl:Y' ? down : host);
  const kept = configOf([at('hive', '/home/u/r', 'local'), at('docs', '/home/u/docs', 'wsl:Y')]);
  const live = { config: kept, state: initialState(0) };
  assert.equal(await workspacesRefusal(kept, machineFor, live), undefined, 'same name, path and machine: unchecked');
  assert.equal(await nestedRefusal(kept, machineFor, kept), undefined);
  const unavailable = { status: 409, message: 'machine wsl:Y is unavailable: not_supported', code: 'machine_unavailable', machine: 'wsl:Y', reason: 'not_supported' };
  assert.deepEqual(await workspacesRefusal(kept, machineFor), unavailable, 'a first setup: new');
  const moved = configOf([at('hive', '/home/u/r', 'local'), at('docs', '/home/u/elsewhere', 'wsl:Y')]);
  assert.deepEqual(await workspacesRefusal(moved, machineFor, live), unavailable, 're-pathed: changed');
});

test('a workspace with a running worker cannot go to another machine at the same path, as a rename that reuses its name would have it (#1326)', async () => {
  const machineFor: MachineFor = (w) => (w.machine === 'local' ? host : fakeWsl(w.machine === 'wsl:X' ? 'X' : 'Y', { fs: { realpath: slashless } }));
  const state: State = {
    ...initialState(1), workers: [{ id: 's1', status: 'working', sessionId: 'u1', activityId: 'local:api' }],
    activities: [{ id: 'local:api', kind: 'local', workspace: 'api' }],
  };
  const live = { config: configOf([at('api', '/home/u/r', 'wsl:X')]), state };
  const next = configOf([at('old', '/home/u/other', 'wsl:X'), at('api', '/home/u/r', 'wsl:Y')]);
  assert.deepEqual(await workspacesRefusal(next, machineFor, live), { status: 409, message: 'workspace api has a running worker' });
  assert.equal(await workspacesRefusal(live.config, machineFor, live), undefined, 'kept where it is');
});

const TWO: Flow[] = [
  { name: 'feature', stages: [{ name: 'spec', from: {} }], transitions: [{ from: 'spec', to: 'end', when: 'done' }] },
  { name: 'bug', stages: [{ name: 'fix', from: {} }], transitions: [] },
];

const savedHome = async (t: TestContext, flows: Flow[]): Promise<string> => {
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows })));
  return home;
};

test('configFrom writes the flows the body sends, a flow without transitions getting them from its stages; no flows keeps the saved ones (#565)', async (t) => {
  const home = await savedHome(t, TWO);
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE' })).comb.flows, TWO, 'an API caller that omits flows');
  const sent: Flow[] = [{ ...TWO[1], name: 'hotfix' }, TWO[0]];
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', flows: sent })).comb.flows, sent);
  const bare = [{ name: 'main', stages: [{ name: 'dev', from: {} }] }] as unknown as Flow[]; // an API caller's flow with no transitions key
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', flows: bare })).comb.flows, [{ name: 'main', stages: [{ name: 'dev', from: {} }], transitions: [{ from: 'dev', to: 'end', when: 'done' }] }]);
});

test('configFrom takes the log level the body sends over the saved one; a body without it keeps the saved one, info when the file has none', async (t) => {
  const bare = await savedHome(t, TWO); // combConfig writes no logLevel
  assert.equal((await configFrom(bare, { prefix: 'HIVE' })).logLevel, 'info');
  assert.equal((await configFrom(bare, { prefix: 'HIVE', logLevel: 'debug' })).logLevel, 'debug');
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify({ ...combConfig({ flows: TWO }), logLevel: 'debug' }));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).logLevel, 'debug', 'an API caller that omits it');
  assert.equal((await configFrom(home, { prefix: 'HIVE', logLevel: 'warn' })).logLevel, 'warn');
  const bad = JSON.parse('{ "prefix": "HIVE", "logLevel": "trace" }') as Parameters<typeof configFrom>[1]; // what an API caller can send
  await assert.rejects(configFrom(home, bad), { message: 'hive.config.json: "logLevel" must be one of: warn, info, debug' });
});

const inStage = (stage: string, n = 1): Task => ({ item: { itemId: `board:${n}`, id: String(n), title: 'T', body: '', url: '', source: 'board' }, stage, boardColumn: 'Ready', auto: true });
const holding = (...stages: string[]): { tasks: Task[] } => ({ tasks: stages.map((s, i) => inStage(s, i + 1)) });

test('strandedTasks names the first flow whose tasks a save leaves with no stage of their flow, with the count (#565)', () => {
  assert.deepEqual(strandedTasks(holding('fix', 'fix', 'spec'), TWO, [TWO[0]], {}), { flow: 'bug', count: 2 }, 'a deleted flow holding tasks');
  const replaced: Flow = { ...TWO[1], stages: [{ name: 'patch', from: {} }], transitions: [] };
  assert.deepEqual(strandedTasks(holding('fix'), TWO, [TWO[0], replaced], {}), { flow: 'bug', count: 1 }, 'every stage of the flow replaced');
});

test('strandedTasks passes an empty flow\'s deletion, a flow rename and a stage rename (#565)', () => {
  assert.equal(strandedTasks(holding('spec'), TWO, [TWO[0]], {}), undefined, 'bug held nothing');
  assert.equal(strandedTasks(holding('fix'), TWO, [TWO[0], { ...TWO[1], name: 'hotfix' }], {}), undefined);
  const renamed: Flow = { ...TWO[1], stages: [{ name: 'patch', from: {} }], transitions: [] };
  assert.equal(strandedTasks(holding('fix'), TWO, [TWO[0], renamed], { fix: 'patch' }), undefined, 'fix → patch is a rename, not a deletion');
  const { stage: _, ...outside } = inStage('fix', 9);
  assert.equal(strandedTasks({ tasks: [outside] }, TWO, [TWO[0]], {}), undefined, 'a task outside the flow (#566) is in no flow to strand');
});

test('strandedTasks passes a flow whose every stage went when the save chose where its tasks go, and still strands the stage with no choice (#368)', () => {
  const replaced: Flow = { ...TWO[1], stages: [{ name: 'patch', from: {} }], transitions: [] };
  assert.equal(strandedTasks(holding('fix'), TWO, [TWO[0], replaced], {}, { fix: 'patch' }), undefined);
  assert.deepEqual(strandedTasks(holding('fix', 'spec'), TWO, [replaced], {}, { fix: 'patch' }), { flow: 'feature', count: 1 });
});

test('stageMovesOf answers each fault in its own words, and a move of two stages onto one (#368)', () => {
  const named = (name: string, ...stages: string[]): Flow => ({ name, stages: stages.map((s) => ({ name: s, from: {} })), transitions: [] });
  const saved = [named('main', 'spec', 'dev', 'qa'), named('bug', 'fix')];
  const next = [named('main', 'Spec', 'build', 'qa'), named('bug', 'patch')];
  const of = (raw: unknown, renames: Record<string, string> = {}) => () => stageMovesOf(raw, renames, saved, next);
  for (const raw of [null, [], 'dev', { dev: 1 }]) assert.throws(of(raw), new Error('stageMoves must map stage names to stage names'));
  assert.throws(of({ ghost: 'build' }), new Error('Unknown stage to move: "ghost"'));
  assert.throws(of({ spec: 'build' }, { spec: 'Spec' }), new Error('Stage "spec" is both renamed and moved'));
  assert.throws(of({ qa: 'build' }), new Error('Stage "qa" is moved, but this config still has a stage of that name'));
  assert.throws(() => stageMovesOf({ dev: 'qa' }, { spec: 'dev' }, saved, [named('main', 'dev', 'qa')]), new Error('Stage "dev" is moved, but this config still has a stage of that name'), 'another stage was renamed to it');
  assert.throws(of({ dev: 'ghost' }), new Error('Stage "dev" moves to "ghost", which is not in the new stages'));
  assert.throws(of({ spec: 'build', dev: 'patch' }), new Error('The stages of flow "main" move to more than one flow'));
  assert.deepEqual([of(undefined)(), of({ spec: 'build', dev: 'build', fix: 'patch' })()], [{}, { spec: 'build', dev: 'build', fix: 'patch' }]);
});

test('configFrom refuses a bad stageMoves and never writes a good one to the config (#368)', async (t) => {
  const home = await savedHome(t, TWO);
  const flows: Flow[] = [TWO[0], { ...TWO[1], stages: [{ name: 'patch', from: {} }] }];
  await assert.rejects(configFrom(home, { prefix: 'HIVE', flows, stageMoves: { ghost: 'patch' } }), new Error('Unknown stage to move: "ghost"'));
  assert.equal(JSON.stringify(await configFrom(home, { prefix: 'HIVE', flows, stageMoves: { fix: 'patch' } })).includes('stageMoves'), false);
});

test('strandedMessage counts one task in the singular and several in the plural (#565)', () => {
  assert.match(strandedMessage('bug', 1), /^Flow "bug" holds 1 task and none of its stages survives/);
  assert.match(strandedMessage('bug', 3), /^Flow "bug" holds 3 tasks and none of its stages survives/);
});

test('configFrom saves the clean up experiment scope a body sends and keeps the saved one when it sends none (#1110)', async (t) => {
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, cleanExperiment: { session: false, transcripts: false } })));
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE' })).cleanExperiment, { session: false, transcripts: false }, 'an API caller that omits it');
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS })).cleanExperiment, CLEAN_EXPERIMENT_DEFAULTS);
});

test('configFrom saves the accounts a body sends and keeps the saved ones when it sends none; the parser still names a bad one (#952)', async (t) => {
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, accounts: { claude: 'work' } })));
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE' })).accounts, { claude: 'work' }, 'an API caller that omits accounts');
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', accounts: { github: 'me' } })).accounts, { github: 'me' });
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', accounts: {} })).accounts, {}, '{} is every provider on the machine\'s login');
  await assert.rejects(configFrom(home, { prefix: 'HIVE', accounts: { codex: 'x' } as unknown as AccountsConfig }), { message: 'hive.config.json: "accounts.codex" is not an account provider; one of: claude, copilot, github' });
});

test('configFrom saves the tier table a body sends and keeps the saved one when it sends none (#1129)', async (t) => {
  const home = await tempDir(t, 'home-');
  const saved = { ...AGENT_TIERS_DEFAULT, claude: { cheap: 'haiku', strong: 'opus' } };
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, agentTiers: saved })));
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE' })).agentTiers, saved, 'an API caller that omits it');
  const sent = { ...AGENT_TIERS_DEFAULT, codex: { cheap: 'gpt-5.6-terra', strong: null } };
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', agentTiers: sent })).agentTiers, sent);
});

test('configFrom saves the claudePlanSidebar a body sends, keeps the saved one when it sends none, and a file without it saves false (#1261)', async (t) => {
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, claudePlanSidebar: true })));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).claudePlanSidebar, true, 'an API caller that omits it');
  assert.equal((await configFrom(home, { prefix: 'HIVE', claudePlanSidebar: false })).claudePlanSidebar, false, 'false is a value, not an absence');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, claudePlanSidebar: undefined })));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).claudePlanSidebar, false);
});

test('configFrom saves the keepDeletedOut a body sends, keeps the saved one when it sends none, and a file without it saves true (#1392)', async (t) => {
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, keepDeletedOut: false })));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).keepDeletedOut, false, 'an API caller that omits it');
  assert.equal((await configFrom(home, { prefix: 'HIVE', keepDeletedOut: true })).keepDeletedOut, true);
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, keepDeletedOut: undefined })));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).keepDeletedOut, true);
});

test('configFrom saves the linuxStallLimit a body sends, keeps the saved one when it sends none, and a file without it saves 10 (#976)', async (t) => {
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, linuxStallLimit: 25 })));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).linuxStallLimit, 25, 'an API caller that omits it');
  assert.equal((await configFrom(home, { prefix: 'HIVE', linuxStallLimit: 40 })).linuxStallLimit, 40);
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, linuxStallLimit: undefined })));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).linuxStallLimit, 10);
});

test('a save keeps each workspace\'s copyDocuments whatever the body says, and a new workspace starts off (#1262)', async (t) => {
  const home = await tempDir(t, 'copy-');
  const file = combConfig({ sources: [GITHUB_ENTRY] }) as { comb: { workspaces: Record<string, unknown>[] } };
  const [hive] = file.comb.workspaces;
  await writeFile(join(home, CONFIG_FILE), JSON.stringify({ ...file, comb: { ...file.comb, workspaces: [{ ...hive, copyDocuments: true }] } }));
  const sent = [{ ...hive, copyDocuments: false }, { ...hive, name: 'site', path: '/site', copyDocuments: true }] as unknown as Workspace[];
  const config = await configFrom(home, { prefix: 'HIVE', workspaces: sent });
  assert.deepEqual(config.comb.workspaces.map((w) => [w.name, w.copyDocuments]), [['hive', true], ['site', false]]);
});

test('a save keeps the saved variableDefinitions whatever the body says (#1262)', async (t) => {
  const home = await tempDir(t, 'settings-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ flows: TWO, variableDefinitions: { e2e: { type: 'text' } } })));
  const body = { prefix: 'HIVE', variableDefinitions: {} } as Parameters<typeof configFrom>[1];
  assert.deepEqual((await configFrom(home, body)).variableDefinitions, { e2e: { type: 'text' } });
});

test('workspaceRenamesRefusal names the first problem of the map, takes a swap, and has nothing to say with no saved file or a malformed list (#1326)', () => {
  const rows = (...names: string[]) => names.map((name) => ({ name }));
  const bad = (renames: unknown, sent: unknown, message: string): void =>
    assert.deepEqual(workspaceRenamesRefusal(renames, sent, ['hive', 'site']), { status: 400, message }, JSON.stringify(renames));
  bad(['hive'], rows('hive'), 'workspaceRenames must map workspace names to workspace names');
  bad({ hive: 3 }, rows('hive'), 'workspaceRenames must map workspace names to workspace names');
  bad({ nope: 'x' }, rows('x'), 'workspaceRenames: nope is not a saved workspace');
  bad({ hive: 'app' }, rows('site'), 'workspaceRenames: app is not a workspace of this config');
  bad({ hive: 'app', site: 'app' }, rows('app'), 'workspaceRenames: hive and site both rename to app');
  bad({ hive: 'app' }, undefined, 'workspaceRenames: app is not a workspace of this config'); // a body with no workspaces keeps the saved ones
  assert.equal(workspaceRenamesRefusal({ hive: 'site', site: 'hive' }, rows('site', 'hive'), ['hive', 'site']), undefined, 'a swap');
  assert.equal(workspaceRenamesRefusal({ hive: 'app' }, rows('app', 'hive'), ['hive', 'site']), undefined, 'the old name on a new workspace');
  assert.equal(workspaceRenamesRefusal({}, rows('hive'), ['hive']), undefined);
  assert.equal(workspaceRenamesRefusal(undefined, rows('hive'), ['hive']), undefined);
  assert.equal(workspaceRenamesRefusal({ nope: 'x' }, rows('x'), undefined), undefined, 'no saved file: ignored');
  for (const sent of ['x', [null], [{ name: 3 }]]) assert.equal(workspaceRenamesRefusal({ nope: 'x' }, sent, ['hive']), undefined, 'the parser names a malformed list');
});

test('a save waits for the distro of a workspace it adds, and not for one it leaves as it was (#1314)', async () => {
  let waits = 0;
  const distro = { ...fakeWsl('X', { fs: { realpath: slashless } }), whenReady: async () => { waits += 1; } };
  const machineFor: MachineFor = (w) => (w.machine === 'wsl:X' ? distro : host);
  const next = configOf([at('site', '/home/u/r', 'wsl:X')]);
  assert.equal(await workspacesRefusal(next, machineFor, { config: next, state: initialState(0) }), undefined);
  assert.equal(waits, 0);
  assert.equal(await workspacesRefusal(next, machineFor, { config: configOf([]), state: initialState(0) }), undefined);
  assert.equal(waits, 1);
});
