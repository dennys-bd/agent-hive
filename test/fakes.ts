import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ARCHIVE_ITEM, CLOSE_ISSUE, COMMENTS, DELETE_ISSUE, DELETE_ITEM, ISSUE_BY_NUMBER, ISSUE_ID, ITEMS, PROBE, PROJECTS, PROJECT_FIELDS, ITEM_FIELDS, SELECT_FIELDS, SET_OPTION, REPOSITORY_ID, CREATE_ISSUE, ADD_PROJECT_ITEM, REPOSITORY_LABELS, VIEWER,
} from '../src/sources/github-queries.js';
import type { GithubOn } from '../src/github-on.js';
import { type LegacyStage, stripLegacy, transitionsOf } from '../src/config-migrate.js';
import { citedColumns, onSource } from '../src/tasks.js';
import { flatten, MAIN_FLOW } from '../src/flows.js';
import { flowed } from './fixtures/main-flow.js';
import { initialState } from '../src/orchestrator.js';
import { saveState } from '../src/state-store.js';
import type { Logger } from '../src/log.js';
import type { KeepAwakeSpawn } from '../src/keep-awake.js';
import type { ClickupSourceConfig } from '../src/sources/clickup-listing.js';
import type { GqlJson } from '../src/sources/github-gql.js';
import type { FactLog, RecordInput } from '../src/facts.js';
import type { Pty, PtySpawnOptions, SpawnPty } from '../src/pty-host.js';
import type { Source, SourceConfig, SourceTaskProps, SourceQuota, SourceSpec, State, TaskFilter, Stage, Transition, Flow, Gql, ItemAction, SourceItemRead, MoveAction, Workspace, SpawnOptions, LaunchPty, PtyHandlers, PtyLaunch, PlanLimitsReport, RateLimits, Exec } from '../src/types.js';
import { AGENT_TIERS_DEFAULT, APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, EDITOR_DEFAULTS, SHUTDOWN_IDLE_DEFAULT, MCP_DEFAULTS } from '../src/types.js';
import { tempDir, type AfterHost } from './temp-dir.js';
import { type Machine, type MachineFs, type MachineInfo, type MachinePty, pathsOf, type RunResult } from '../src/machine.js';
import { fakeMachine as localMachine } from './fake-machine.js';
export { withToplevel } from './fake-machine.js';
import { createPtyHost } from '../src/pty-host.js';
import { AGENTS } from '../src/agents.js';
import { transcriptDir } from '../src/agents/claude-transcript.js';
import { runners } from '../src/agents/registry.js';
import type { AgentRun } from '../src/agents/runner.js';

export interface FakeWorker {
  launch: PtyLaunch;
  handlers: PtyHandlers;
  options?: SpawnOptions; // the third argument the server passed: how a test reaches the server's pty host
  killed: number;
  releaseKill(): void; // with holdKills: resolves the pending kill() and makes later kills resolve at once (the process is gone)
}

export interface FakeSpawnOptions {
  startError?: string; // every worker's `started` rejects with it, like a pty that would not spawn
  holdKills?: boolean; // kill() stays pending until releaseKill(): what the awaited-kill tests need
  neverStarts?: boolean; // every worker's `started` stays pending, like a Linux terminal that only settles when its window closes (#249)
}

function fakeStarted({ startError, neverStarts }: FakeSpawnOptions): Promise<void> {
  if (neverStarts) return new Promise<void>(() => {});
  return startError === undefined ? Promise.resolve() : Promise.reject(new Error(startError));
}

/** A LaunchPty that opens nothing: records every call and exposes the handlers so a test can report errors and exits. */
export function fakeSpawn(options: FakeSpawnOptions = {}): { spawn: LaunchPty; workers: FakeWorker[] } {
  const workers: FakeWorker[] = [];
  const spawn: LaunchPty = (launch, handlers, spawnOptions) => {
    let released = false;
    const pending: (() => void)[] = [];
    const worker: FakeWorker = {
      launch, handlers, options: spawnOptions, killed: 0,
      releaseKill: () => {
        released = true;
        for (const resolve of pending.splice(0)) resolve();
      },
    };
    workers.push(worker);
    return {
      started: fakeStarted(options),
      kill: () => {
        worker.killed += 1;
        if (!options.holdKills || released) return Promise.resolve();
        return new Promise<void>((resolve) => { pending.push(resolve); });
      },
    };
  };
  return { spawn, workers };
}

// The run LAUNCH's agent renders (#924): ptyCommand's expected strings were written against these paths
const LAUNCH_RUN: AgentRun = {
  ptyId: 'W1', cwd: '/repo/.hive/worktrees/hive-1-task', port: 4242, paths: pathsOf(process.platform), runDir: '/r', withHive: true, external: [], hooksPath: '/repo/.hive/hooks.json', pluginDir: '/home/agent-hive/plugin', mcpPath: '/repo/.hive/prompts/W1.mcp.json',
  session: { id: 'a1b2c3d4-0000-4000-8000-000000000001', resume: false }, extraArgs: [],
};

/** A launch's agent as Claude's runner renders `run` over LAUNCH's own (#924). */
export const claudeLaunch = (run: Partial<AgentRun> = {}): NonNullable<PtyLaunch['agent']> =>
  ({ command: AGENTS.claude.command, argv: runners.claude.launch({ ...LAUNCH_RUN, ...run }) });

export const LAUNCH: PtyLaunch = {
  ptyId: 'W1', slug: 'hive-1-task', cwd: '/repo/.hive/worktrees/hive-1-task', port: 4242, promptPath: '/repo/.hive/prompts/hive-1-task.md', agent: claudeLaunch(),
};

/** The plain words of a launch's argv (#924): the agent's own args, the model and the session, what PtyLaunch.args held before. */
export const plainArgs = (launch: Pick<PtyLaunch, 'agent'> | undefined): string[] =>
  (launch?.agent?.argv ?? []).filter((arg): arg is string => typeof arg === 'string');

/** The value behind the `at`-th of one of the Hive's own flags in a launch's argv (#924); undefined when it has none. */
export const launchFlag = (launch: Pick<PtyLaunch, 'agent'> | undefined, flag: string, at = 0): string | undefined =>
  (launch?.agent?.argv ?? []).flatMap((arg) => (typeof arg === 'string' || arg[0] !== flag ? [] : [arg[1]]))[at];

export const OPTIONS = ['Ready', 'In progress', 'In review', 'Done'];

/** What every config fixture carries now that `auth` is required: the transport the tests never exercise. */
export const AUTH = { github: 'cli' } as const;

/** What every github source fixture carries now that `filter` is a required list of rules (#245): no restriction, today's behaviour. */
export const FILTER: TaskFilter = [];

/** A Response with a JSON body: what a fake fetch answers with, in both node:test and vitest. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Which query it is: the constants are compared by identity, the relations query is built per poll and matched by its shape. */
function queryName(query: string): string {
  if (query === PROJECTS) return 'projects';
  if (query === PROJECT_FIELDS) return 'fields';
  if (query === SELECT_FIELDS) return 'selectFields';
  if (query === ITEMS) return 'items';
  if (query === PROBE) return 'probe';
  if (query === ITEM_FIELDS) return 'itemFields';
  if (query === ISSUE_BY_NUMBER) return 'issueByNumber';
  if (query === SET_OPTION) return 'setOption';
  if (query === COMMENTS) return 'comments';
  if (query === VIEWER) return 'viewer';
  if (query === ARCHIVE_ITEM) return 'archiveItem';
  if (query === DELETE_ITEM) return 'deleteItem';
  if (query === CLOSE_ISSUE) return 'closeIssue';
  if (query === DELETE_ISSUE) return 'deleteIssue';
  if (query === ISSUE_ID) return 'issueId';
  if (query === REPOSITORY_ID) return 'repositoryId';
  if (query === CREATE_ISSUE) return 'createIssue';
  if (query === ADD_PROJECT_ITEM) return 'addProjectItem';
  if (query === REPOSITORY_LABELS) return 'repositoryLabels';
  if (query.includes('nodes(ids:')) return 'members'; // #1213: membersQuery is built per batch
  if (query.includes('addLabelsToLabelable(')) return 'addLabels'; // #767: labelsMutation is built per count, so it is matched by shape
  return query.includes('blocking(') ? 'relations' : 'unknown';
}

/** A Source's item for a double (#567): gone unless the test says otherwise. */
export const goneItem = async (): Promise<SourceItemRead> => ({ reason: 'gone' });

export interface GqlCall { name: string; query: string; variables?: Record<string, string | number | boolean> }

/**
 * A Gql that runs nothing: `responses` is keyed by query name and holds the `data` to answer with. An array value is a queue,
 * one entry per successive call of that query — what a two-page `items` response needs. An unknown key rejects, like a failed call.
 */
export function fakeGql(responses: Record<string, unknown>): { calls: GqlCall[]; gql: Gql } {
  const calls: GqlCall[] = [];
  const queues: Record<string, unknown> = { ...responses };
  const gql: Gql = async (query, variables) => {
    const name = queryName(query);
    calls.push({ name, query, variables });
    if (!(name in queues)) throw new Error(`unexpected graphql call: ${name}`);
    const value = queues[name];
    return Array.isArray(value) ? (value as unknown[]).shift() : value;
  };
  return { calls, gql };
}

export interface JsonCall { query: string; variables: Record<string, unknown> }

/** A GqlJson that runs nothing (#757): `answer` maps each call to its data, a throw is GitHub's refusal; every call is recorded. */
export function fakeGqlJson(answer: (query: string, variables: Record<string, unknown>) => unknown): { calls: JsonCall[]; gql: GqlJson } {
  const calls: JsonCall[] = [];
  const gql: GqlJson = async (query, variables) => {
    calls.push({ query, variables });
    return answer(query, variables);
  };
  return { calls, gql };
}

/** Every machine's gh client over one fake of the writes' GraphQL (#1329); a bare gh call fails its test. */
export const githubOver = (gqlJson: GqlJson): GithubOn => () => ({
  gqlJson, gql: (query, variables) => gqlJson(query, variables ?? {}), gh: async () => { throw new Error('a bare gh call'); },
});

/** The name every single-source fixture gives its source (#180): what the server namespaces its items with (`board:I1`). */
export const SOURCE = 'board';
/** Every source fixture's task properties (#688): every property fixed, the workspace on WORKSPACE ('hive'), the Comb's one workspace, and auto on. */
export const FIXED: SourceTaskProps = { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] };
/** A comb.sources entry named SOURCE around a source's fields, ids unqualified: today's single source, as a raw config value. */
export const sourceEntry = (fields: Record<string, unknown>): Record<string, unknown> => ({ name: SOURCE, qualifyId: false, taskProps: FIXED, ...fields });
/** The epics keys every GitHub source fixture carries (#30): a new source's mode and follows, switchAt on STAGES' one stage. combConfig gives
 * them to every GitHub entry, switchAt on the fixture's own first stage; a key the entry sets wins, undefined included. */
export const EPICS = { epics: 'show', epicFollows: 'aheadThenBehind', switchAt: 'fila', epicDeleteActivity: false } as const;
/** The GitHub source every setup body fixture sends. */
export const GITHUB_ENTRY: Extract<SourceConfig, { type: 'github' }> = { name: SOURCE, qualifyId: false, type: 'github', owner: 'acme', number: 6, filter: FILTER, taskProps: FIXED, ...EPICS };

/** A Jira source (#820): every key its member requires, switchAt on STAGES' one stage. */
export const JIRA_ENTRY: Extract<SourceConfig, { type: 'jira' }> = {
  name: 'tickets', qualifyId: false, type: 'jira', site: 'acme.example', project: 'ABC', filter: [], taskProps: FIXED,
  epics: 'run', epicFollows: 'behind', switchAt: 'fila', tree: { epics: false, subtasks: false }, blockingLinkTypes: ['Blocks'],
  issueType: 'Story', subtaskType: 'Sub-task', doneStatus: 'Done',
};

/** A ClickUp source (#1247): every key its member requires, on one List of a Folder, switchAt on STAGES' one stage. Made-up ids. */
export const CLICKUP_ENTRY: ClickupSourceConfig = {
  name: 'sprint', qualifyId: false, type: 'clickup', team: '9001', scope: { space: '701', folders: ['801'], list: '901' }, createList: '901', filter: [], taskProps: FIXED,
  epics: 'run', epicFollows: 'behind', switchAt: 'fila', subtasks: true,
};

/** A move to `column` (#286): what every onStart and most onFinish entries are. */
export const move = (column: string): MoveAction => ({ type: 'move', column });

/** One stage that reproduces today's flow on SOURCE: Ready → In progress on start → In review on finish, then the task leaves. */
export const STAGES: LegacyStage[] = [
  { name: 'fila', from: { [SOURCE]: ['Ready'] }, onStart: { [SOURCE]: [move('In progress')] }, onFinish: { [SOURCE]: [move('In review')] }, prompt: 'Task #{id}: {title}\n\n{body}' },
];

/** Stages for a Comb without a source: nothing enters from a source column, nothing is written to one. */
export const LOCAL_STAGES: Stage[] = [{ name: 'fila', from: {}, prompt: 'Task {id}: {title}\n\n{body}' }];

/** The name every single-workspace fixture gives its workspace (#179): what a task resolves to through the Comb's only workspace. */
export const WORKSPACE = 'hive';
/** The `workspaces` a setup body sends for a Comb with one workspace at `path`. */
export const workspacesAt = (path: string): Workspace[] => [{ name: WORKSPACE, path, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }]; // no env (#348); run commands live in comb.commands (#511)

// #134: the migration's transitions over a fixture's stages, when they are stages at all; a malformed list is the parser's to name
const derivedFlow = (stages: unknown): Transition[] =>
  (Array.isArray(stages) && stages.every((s) => typeof s === 'object' && s !== null && typeof (s as { name?: unknown }).name === 'string') ? transitionsOf(stages as LegacyStage[]) : []);

// #30: the name of a fixture's first stage, what a GitHub entry without switchAt switches at; STAGES' own when the list is not one
const firstStage = (stages: unknown): string => {
  const first: unknown = Array.isArray(stages) ? stages[0] : undefined;
  return typeof first === 'object' && first !== null && typeof (first as { name?: unknown }).name === 'string' ? (first as { name: string }).name : EPICS.switchAt;
};
// #30: a GitHub entry gets the epics keys it lacks, so a fixture with its own flow still parses; anything else is left for the parser to name
const withEpics = (stages: unknown) => (entry: unknown): unknown =>
  (typeof entry === 'object' && entry !== null && (entry as { type?: unknown }).type === 'github' ? { ...EPICS, switchAt: firstStage(stages), ...entry } : entry);

/** A setup body whose sources switch at one of its own stages (#30): a source whose switchAt names none takes the first. What a server test posts
 * with its own flow, so the switchAt check config.test covers never trips an unrelated test. */
export function onOwnStages<T extends { sources?: SourceConfig[]; flows?: readonly Flow[] }>(body: T): T {
  const names = flatten(body.flows ?? []).stages.map((s) => s.name);
  if (names.length === 0 || body.sources === undefined) return body;
  return { ...body, sources: body.sources.map((s) => (names.includes(s.switchAt) ? s : { ...s, switchAt: names[0] })) };
}

/** A settings body's `flows` (#565): one main flow around `stages`, its transitions the migration's over them unless given, so a legacy fixture's
 * onFinish still becomes its transitions' sources. */
export const bodyFlows = (stages: readonly LegacyStage[], transitions?: Transition[]): Flow[] =>
  [{ name: MAIN_FLOW, stages: [...stages] as unknown as Stage[], transitions: transitions ?? transitionsOf(stages) }];

/**
 * A raw hive.config.json around a Comb: `prefix` (HIVE), one workspace at `path` (/repo), `sources` ([] unless given; `board` is shorthand for
 * one entry named SOURCE), `stages` (STAGES). Every other key lands at the top level, `auth` included: AUTH unless the caller passes its
 * own (`auth: undefined` leaves it out of the parse). The viewer settings are the form defaults unless the caller passes its own
 * (`onClose: undefined` writes a file from before the key (#513); `deleteActivity: undefined` one from before #236;
 * `shutdownIdleMinutes: undefined` one from before #233; `theme: undefined` one from before #296; `terminalFont: undefined` one from before #376;
 * `trustedDomains: undefined` one from before #404; `gitlabHosts: undefined` one from before #1044; `consoleLines: undefined` one from before #353; `shortcuts: undefined` one from before #449; `closeSessionTab: undefined` one from before #614); `commandSemaphores` is [] (#796), `commandSemaphores: undefined` writes a file from before the key;
 * Every GitHub entry gets EPICS' keys it lacks, switchAt on the first of `stages` (#30).
 * `commands` is comb.commands ([] unless given, #511). `flows` is one main flow around `stages` and `transitions` unless given (#564); `transitions` is the migration's over `stages` unless given (#134). A workspace without env is a file from before #348. `editor` is EDITOR_DEFAULTS (#780); `editor: undefined` writes a file without it. `sidebarsPerView: undefined` writes a file from before #821. `signals: undefined` writes a file from before #727. `notifications: undefined` writes a file from before #199. `agentArgs` is { claude: [], codex: [], copilot: [] } (#924, #927); `agentArgs: undefined` writes a file from before the key. `agentModels: undefined` / `agentEnabled: undefined` write a file from before #482. `accounts` is {} (#952); `accounts: undefined` writes a file from before the key.
 */
export function combConfig({
  source, sources = source === undefined ? [] : [sourceEntry(source as Record<string, unknown>)], stages = STAGES, transitions, flows, prefix = 'HIVE', path = '/repo',
  workspaces = [{ name: WORKSPACE, path, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }], commands = [], hiveSource = true, createIn = 'hive', ...rest
}: Record<string, unknown> = {}): Record<string, unknown> {
  return { auth: AUTH, onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', agentArgs: { claude: [], codex: [], copilot: [] }, agentModels: { claude: null, codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false }, agentTiers: AGENT_TIERS_DEFAULT, claudePlanSidebar: false, keepDeletedOut: true, theme: 'system', terminalFont: '', consoleLines: 5000, linuxStallLimit: 10, trustedDomains: [], gitlabHosts: [], variables: {}, variableDefinitions: {}, shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: true }, sidebarsPerView: { left: true, right: true, rightTab: true }, notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: EDITOR_DEFAULTS, mcp: MCP_DEFAULTS, commandSemaphores: [], accounts: {}, ...rest, comb: { prefix, workspaces, sources: Array.isArray(sources) ? sources.map(withEpics(stages)) : sources, flows: flows ?? [{ name: MAIN_FLOW, stages, transitions: transitions ?? derivedFlow(stages) }], commands, hiveSource, createIn } };
}

/** A pre-#134 stage list, onFinish and all, as the flow its migration makes (#134), in one main flow with its flattened pair (#564): what a reducer
 * fixture spreads where it set `stages`. */
export const chained = (stages: readonly LegacyStage[]): Pick<State, 'flows' | 'stages' | 'transitions'> => flowed(stages.map(stripLegacy), transitionsOf(stages));

// A source that has the OPTIONS columns and returns one task named after the configured entry column.
// `resolveDelayMs` makes resolveFields slow so concurrent saves overlap; `quota` gives it a fixed quota reading (none by default);
// `applyError` makes every source action reject with that message (#286). `applied` records each action as `<own id> <type>`; `actions` the same calls whole (#314).
export function fakeSourceFactory(resolveDelayMs = 0, quota?: SourceQuota, applyError?: string): { factory: (config: SourceSpec) => Source; configs: SourceSpec[]; applied: string[]; actions: ItemAction[]; urls: string[] } {
  const configs: SourceSpec[] = [];
  const applied: string[] = [];
  const actions: ItemAction[] = []; // the whole action, reason included (#314)
  const urls: string[] = []; // the url each action carried (#568)
  const factory = (config: SourceSpec): Source => {
    configs.push(config);
    return {
      item: goneItem,
      async resolveFields() {
        if (resolveDelayMs > 0) await sleep(resolveDelayMs);
        for (const { column, by } of citedColumns(config.stages, config.transitions, config.source.name, config.end)) {
          if (!OPTIONS.includes(column)) throw new Error(`"${column}" (${by}) not found in source Status options: ${OPTIONS.join(', ')}`);
        }
      },
      async listItems() {
        const from = config.stages.flatMap((c) => onSource(c.from, config.source.name) ?? [])[0];
        return [{ item: { itemId: 'I1', id: '1', title: `from ${from}`, body: '', url: 'https://github.com/acme/r/issues/1' }, column: from }];
      },
      async setColumn() {},
      async apply(itemId, action, url) {
        applied.push(`${itemId} ${action.type}`);
        actions.push(action);
        urls.push(url);
        if (applyError !== undefined) throw new Error(applyError);
      },
      async settingsOptions() {
        return OPTIONS;
      },
      ...(quota ? { quota: async () => quota } : {}),
    };
  };
  return { factory, configs, applied, actions, urls };
}

/** A Logger that writes nothing: every call becomes a `LEVEL message` line, whatever the level, and setLevel a `LEVEL <level>` line. */
export function fakeLog(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const at = (tag: string) => (message: string): void => {
    lines.push(`${tag} ${message}`);
  };
  return { lines, log: { error: at('ERROR'), record: (level, message) => at(level.toUpperCase())(message), warn: at('WARN'), info: at('INFO'), debug: at('DEBUG'), setLevel: at('LEVEL') } };
}

/** A FactLog that keeps every record it is given, whatever its level (#742). */
export function fakeFacts(): { facts: FactLog; records: RecordInput[] } {
  const records: RecordInput[] = [];
  return { records, facts: { write: (record) => { records.push(record); }, setLevel: () => undefined } };
}

/** Reserves a free localhost port and releases it at once: the caller binds it right after. */
export async function getFreePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const probe = createNetServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : undefined;
      probe.close(() => (port === undefined ? reject(new Error('no free port')) : resolvePromise(port)));
    });
  });
}

/** A fresh Hive's two folders, both removed after the test (#428): an empty home for its own files and a `git init` repo for its workspace.
 * POST /settings checks the workspace on machines.local (#932): its realpath is the real disk's and its git the test's exec, whose top level
 * withToplevel answers. `cap` is the state's worker cap: 0 by default, so a test whose fake source has a task never starts a real claude. */
export async function tempHive(t: AfterHost, cap = 0): Promise<{ home: string; repo: string }> {
  const home = await tempDir(t, 'home-');
  await saveState(home, initialState(cap)); // #727: the cap left the config; a server test's first boot reads it from here, and 0 spawns nothing
  const repo = await tempDir(t, 'repo-');
  await promisify(execFile)('git', ['init', '--quiet', repo]);
  return { home, repo };
}

/** A pty that runs nothing (#251): records what reaches it; the test drives its output and its exit. */
export interface FakePty extends Pty {
  file: string;
  args: string[];
  options: PtySpawnOptions;
  written: string[];
  sizes: [number, number][];
  killed: number;
  emit(data: string): void;
  exit(exitCode?: number): void;
}

/** The first fake pty's pid (#971): a command's stop signals its pty's group for real, so it must be a number no OS gives a process. */
export const FAKE_PID = 2_000_000_000;

/** A SpawnPty that opens nothing: every pty it hands out lands in `ptys`, in spawn order. */
export function fakePtys(): { spawnPty: SpawnPty; ptys: FakePty[] } {
  const ptys: FakePty[] = [];
  const spawnPty: SpawnPty = (file, args, options) => {
    const onData: ((data: string) => void)[] = [];
    const onExit: ((event: { exitCode: number }) => void)[] = [];
    const pty: FakePty = {
      pid: FAKE_PID + ptys.length, // #696
      file, args, options, written: [], sizes: [], killed: 0,
      onData: (listener) => { onData.push(listener); },
      onExit: (listener) => { onExit.push(listener); },
      write: (data) => { pty.written.push(data); },
      resize: (cols, rows) => { pty.sizes.push([cols, rows]); },
      kill: () => { pty.killed += 1; },
      emit: (data) => { for (const listener of onData) listener(data); },
      exit: (exitCode = 0) => { for (const listener of onExit) listener({ exitCode }); },
    };
    ptys.push(pty);
    return pty;
  };
  return { spawnPty, ptys };
}

/** A plan-limits reader's answer with Claude's reading, or none (#929). */
export const claudePlan = (rateLimits?: RateLimits): PlanLimitsReport => ({ readings: rateLimits === undefined ? [] : [{ agent: 'claude', rateLimits }], failures: [] });
/** A plan-limits reader's answer with Claude failing for `reason` (#929). */
export const claudePlanFailure = (reason: string): PlanLimitsReport => ({ readings: [], failures: [{ agent: 'claude', reason }] });

/** A keep-awake child (#226): records its argv and its kills; a kill exits it at once, as SIGTERM ends caffeinate. */
export class FakeKeepAwakeChild extends EventEmitter {
  kills = 0;
  constructor(readonly file: string, readonly args: readonly string[]) {
    super();
  }
  kill(): boolean {
    this.kills += 1;
    this.emit('exit', null, 'SIGTERM');
    return true;
  }
}

/** The holder's spawn (#226), every child it started in order. */
export function fakeKeepAwakeSpawn(): { spawn: KeepAwakeSpawn; children: FakeKeepAwakeChild[] } {
  const children: FakeKeepAwakeChild[] = [];
  const spawn: KeepAwakeSpawn = (file, args) => {
    const child = new FakeKeepAwakeChild(file, args);
    children.push(child);
    return child;
  };
  return { spawn, children };
}

/** A session's transcript as Claude Code leaves it in `cwd`'s transcript dir once a prompt ran (#586): a run whose session has none is
 * forgotten at its exit. CLAUDE_CONFIG_DIR must point at a temp dir first. */
export async function writeTranscript(cwd: string, sessionId: string): Promise<string> {
  const dir = transcriptDir(fakeMachine(), cwd);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await writeFile(path, '{}\n');
  return path;
}

/** What a test gives a fake machine (#159): each part replaces the default. */
export interface FakeMachineParts { exec?: Exec; fs?: Partial<MachineFs>; run?: Machine['run']; pty?: Partial<MachinePty>; info?: Partial<MachineInfo>; process?: Machine['process']; watch?: Machine['watch'] }

// A pty side that spawns nothing: the rest is a fake PtyHost's, so an adopt or a subscribe still works
function idlePty(): MachinePty {
  const host = createPtyHost(fakePtys().spawnPty);
  return {
    spawn: () => { throw new Error('fakeMachine: no pty.spawn given'); },
    write: (id, data) => host.write(id, data), resize: (id, cols, rows, redraw) => host.resize(id, cols, rows, redraw),
    subscribe: (id, onData, onExit) => host.subscribe(id, onData, onExit), kill: (id) => host.kill(id), pid: (id) => host.pid(id),
    has: (id) => host.has(id), adopt: (id, pty) => host.adopt(id, pty), forget: (id) => host.forget(id),
  };
}

// A watch that never fires (#935): a test that needs events or errors passes its own
const IDLE_WATCH: Machine['watch'] = () => ({ close: () => undefined });

/** A Machine for a test (#159): fake-machine.ts' local machine (the real disk, the given exec turned into MachineError, an exec not given
 * answering '', the facts read from process.env at each info()), with a pty that spawns nothing unless one is given and each given part
 * over it, and a watch that never fires unless one is given. */
export function fakeMachine(parts: FakeMachineParts = {}): Machine {
  const base = localMachine(parts.exec === undefined ? {} : { exec: parts.exec });
  return {
    ...base, fs: { ...base.fs, ...parts.fs }, run: parts.run ?? base.run, pty: { ...idlePty(), ...parts.pty }, watch: parts.watch ?? IDLE_WATCH,
    info: () => ({ ...base.info(), ...parts.info }), paths: parts.info?.platform === undefined ? base.paths : pathsOf(parts.info.platform),
    ...(parts.process === undefined ? {} : { process: parts.process }),
  };
}

/** A machine run's answer (#159): code 0 passes; any other code carries the tail a step's failure shows. */
export const runResult = (code: number | string, tail = ''): RunResult =>
  ({ code, stdout: Buffer.alloc(0), stderr: '', tail, ...(code === 0 ? {} : { failure: `exit code ${code}` }) });
