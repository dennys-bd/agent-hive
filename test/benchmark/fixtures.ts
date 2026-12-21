import { type Snapshot, startWatch, type WatchClient, type WatchDeps, type WatchEnd, type WatchTask } from '../../src/benchmark/watcher.js';
import type { RunIo } from '../../src/benchmark/runner-io.js';
import type { StageUsage } from '../../src/benchmark/prices.js';
import type { TestContext } from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunDeps, RunMarker } from '../../src/benchmark/run-home.js';
import { tempDir } from '../temp-dir.js';
import type { DaemonClient } from '../../src/benchmark/daemon-client.js';
import type { ChildLike } from '../../src/benchmark/daemon.js';
import type { Run } from '../../src/benchmark/exec.js';
import { initialState } from '../../src/orchestrator.js';
import { parseConfig } from '../../src/config.js';
import { combConfig } from '../fakes.js';
import type { Command, Transition, Activity, Arm, ArmOverrides, ArmSetup, BenchFlow, BenchIsolation, BenchRun, BenchStage, Config, Experiment, Stage, State, Task, Worker } from '../../src/types.js';
import { mainFlows } from '../fixtures/main-flow.js';

const promptStage = (name: string, call: string, extra: Partial<BenchStage> = {}): BenchStage => ({ name, prompt: `${call} {title}\n\n{body}`, agent: 'claude', ...extra });
export const SETUP_FLOW: BenchFlow = {
  copiedAt: '2026-10-21T09:00:00.000Z', commands: [], dropped: [],
  stages: [promptStage('Spec', '/hive:spec'), promptStage('Plan', '/hive:plan', { session: 'continue' }), promptStage('Build', '/hive:build'), promptStage('PR', '/hive:pr')],
  transitions: [{ from: 'Spec', to: 'Plan', when: 'done' }, { from: 'Plan', to: 'Build', when: 'done' }, { from: 'Build', to: 'PR', when: 'done' }, { from: 'PR', to: 'end', when: 'done' }],
};
export const SETUP: ArmSetup = {
  flow: SETUP_FLOW, plugins: [], rules: { allow: [], deny: [] }, tasks: [{ key: 'T1', title: 'One', body: 'b', blockedBy: [] }],
  items: {}, worktree: { setup: 'RUN pnpm install', teardown: '' },
};

export const ISOLATION: BenchIsolation = {
  environment: { all: 'local' }, network: { all: [] }, permissionMode: { all: 'dontAsk' }, allowedTools: { all: [] }, deniedTools: { all: [] },
  limits: { all: { turns: 200 } }, env: { all: { CI: '1' } }, betweenRounds: { all: 'fresh-worktree' },
};

export const arm = (id: string, letter: string, overrides: ArmOverrides = {}): Arm => ({ id, letter, name: `arm ${letter}`, overrides });

// The home under the fake Hive home /hive: the guard wants exactly <hiveDir>/benchmark/<id>/runs/<token>
export const run = (token: string, patch: Partial<BenchRun> = {}): BenchRun => ({
  token, armId: 'a1', round: 1, status: 'running', home: `/hive/benchmark/exp-1/runs/${token}`, branch: `neutral/${token}`,
  startedAt: '2026-10-21T10:00:00.000Z', sleptMs: 0, delivered: 0, total: 1, interventions: [], ...patch,
});

export const experiment = (patch: Partial<Experiment> = {}): Experiment => ({
  id: 'exp-1', name: 'Skills', status: 'draft', createdAt: '2026-10-21T09:00:00.000Z', createdBy: { kind: 'user' },
  workspace: 'hive', plugin: { version: '0.1.0', hash: 'p'.repeat(64) }, seedHash: 's'.repeat(64), tasksHash: 't'.repeat(64),
  base: SETUP, arms: [arm('a1', 'A'), arm('a2', 'B')],
  seed: { workspace: 'hive', commit: 'a'.repeat(40), reference: [], sample: { command: 'pnpm dev', url: '', files: [] }, scenarios: [], withNestedRepos: true, tests: { command: '', timeoutMs: 1_800_000 } },
  pace: { pairs: 3, until: '07:00', runTimeoutMs: 72_000_000, workersPerArm: 3, cap: {} },
  isolation: ISOLATION, blindness: { on: true, forbiddenWords: ['benchmark'] },
  evaluation: { collectors: [], dynamic: true, tester: { agent: 'claude', model: 'sonnet' }, scenarioWalks: 1, judge: { agent: 'claude' }, rubric: '' },
  rounds: [], sleeps: [], ...patch,
});

export const stateWith = (...experiments: Experiment[]): State => ({ ...initialState(0), benchmark: { experiments } });

export const runMarker = (patch: Partial<RunMarker> = {}): RunMarker => ({
  experiment: { id: 'exp-1', name: 'Skills' }, arm: { letter: 'A', name: 'arm A' }, round: 1, pairs: 3, token: 'aaaa1', frozen: false, ...patch,
});

// A write into a frozen object throws in an ES module, so a reducer that mutates fails the test where it writes
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export interface Call { file: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }

export function fakeRun(answer: (call: Call) => string | Error = () => ''): { run: Run; calls: Call[] } {
  const calls: Call[] = [];
  const run: Run = async (file, args, opts = {}) => {
    const call: Call = { file, args, ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }), ...(opts.env === undefined ? {} : { env: opts.env }) };
    calls.push(call);
    const out = answer(call);
    if (out instanceof Error) throw out;
    return { stdout: out };
  };
  return { run, calls };
}

export const line = (call: Call): string => [call.file, ...call.args].join(' ');

export function fakeChild(exitCode: number | null = null): { child: ChildLike; kills: string[] } {
  const kills: string[] = [];
  return { kills, child: { pid: 7, exitCode, kill: (signal?: NodeJS.Signals): boolean => { kills.push(signal ?? 'SIGTERM'); return true; } } };
}

export const WS_PATH = '/work/hive';
// The main Hive's config: the workspace has a nested repo, its own env, base branch, setup and teardown, and the Hive a branch template
export const mainConfig = (): Config => parseConfig(combConfig({
  path: WS_PATH, branch: 'feat/{id}', stages: [{ name: 'Todo', from: {} }],
  workspaces: [{ name: 'hive', path: WS_PATH, env: { A: '1' }, fork: null, nestedRepos: ['docs'], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', baseBranch: 'develop', setup: 'RUN old', teardown: 'RUN old' }],
}));

// A Hive home whose experiment pinned two versions of hive:spec (only `terse` mapped by the tests) and one seed file. The current store
// holds another text for `terse` and a version `fresh` the pin lacks: a run must read the pin, never the current store (#459)
export async function benchHome(t: TestContext): Promise<{ hiveDir: string; calls: Call[]; lines: string[]; deps: RunDeps }> {
  const hiveDir = await tempDir(t, 'bench-');
  const writeVersion = async (home: string, version: string, text: string): Promise<void> => {
    const dir = join(home, 'custom', 'hive', 'spec', version);
    await mkdir(join(dir, 'files'), { recursive: true });
    await writeFile(join(dir, 'version.json'), JSON.stringify({ name: version, from: null, workspaces: ['other'] }));
    await writeFile(join(dir, 'files', 'SKILL.md'), text);
  };
  const pin = join(hiveDir, 'benchmark', 'exp-1', 'plugin');
  for (const version of ['terse', 'long']) await writeVersion(pin, version, `Spec skill for this arm, ${version}.`);
  await writeVersion(hiveDir, 'terse', 'Current text, edited after the pin.');
  await writeVersion(hiveDir, 'fresh', 'Made after the pin.');
  await mkdir(join(hiveDir, 'benchmark', 'exp-1', 'seed'), { recursive: true });
  await writeFile(join(hiveDir, 'benchmark', 'exp-1', 'seed', 'ref.md'), 'Reference.');
  const { run, calls } = fakeRun();
  const lines: string[] = [];
  let i = 0;
  return { hiveDir, calls, lines, deps: { hiveDir, config: mainConfig(), exec: run, random: () => ((i++ * 7) % 36) / 36, log: (l) => lines.push(l) } };
}

export function task(n: number, stage: string, extra: Partial<Task> = {}): Task {
  return { item: { itemId: `local:${n}`, id: `MON-${n}`, title: `Task ${n}`, body: '', url: '' }, stage, boardColumn: '', auto: n === 1, created: true, ...extra };
}
const activityId = (itemId: string): string => `act-${itemId.replace('local:', '')}`;
/** Each task gets its activity and record (#629: error, stopped and the slug live there, not on the task); `acts[i]` adds to the i-th task's activity. */
export function snap(tasks: Task[], workers: Worker[] = [], acts: Partial<Activity>[] = []): Snapshot {
  const ids = tasks.map((t) => activityId(t.item.itemId));
  return {
    tasks, stages: [], workers,
    activities: ids.map((id, i): Activity => ({ id, kind: 'task', workspace: 'agent-hive', slug: `hive-mon-${i + 1}-task-${i + 1}`, ...acts[i] })),
    activityRecords: ids.map((id, i) => ({ id, taskIds: [tasks[i].item.itemId], sessions: [] })),
  };
}
export const worker = (n: number, runId: string, extra: Partial<Worker> = {}): Worker => ({ id: `w-${runId}`, runId, activityId: `act-${n}`, status: 'working', ...extra });

/** A clock that moves only when slept on. */
export function clock(start: Date): { now(): Date; sleep(ms: number): Promise<void>; slept: number[] } {
  let at = start.getTime();
  const slept: number[] = [];
  return { now: () => new Date(at), sleep: async (ms) => { slept.push(ms); at += ms; }, slept };
}

/** A task of the run's graph: item id local:<n>, the seed's key and title (#473), blockers by number. */
export const watchTask = (n: number, blockedBy: number[] = [], key = `T${n}`, title = `Task ${n}`): WatchTask =>
  ({ itemId: `local:${n}`, key, title, blockedBy: blockedBy.map((b) => `local:${b}`) });

export const SHA = 'c'.repeat(40);
// The user's real flow shape (#536): source entry and start actions, an approval, a skill stage, commands, an evaluation, a delayed
// delete activity, and a transition that moves the source's card
export const BENCH_STAGES: Stage[] = [
  { name: 'Spec', from: { board: ['Ready'] }, onStart: { board: [{ type: 'move', column: 'In progress' }] }, prompt: '/hive:spec {id}', agent: 'codex', model: 'gpt-5' },
  { name: 'Plan', from: {}, action: 'skill', skill: 'plan' },
  { name: 'Build', from: {}, prompt: '/hive-build {title}', approval: true },
  { name: 'Checks', from: {}, action: 'commands', commands: ['test', 'lint'], stopOnFailure: true, onMissing: 'fail' },
  { name: 'Review', from: {}, action: 'evaluate', reviewers: [], judge: { agent: 'claude', model: 'opus' }, threshold: 7, rubric: 'correctness' },
  { name: 'Done', from: {}, action: 'deleteActivity', after: '5d' },
];
export const BENCH_TRANSITIONS: Transition[] = [
  { from: 'Spec', to: 'Plan', when: 'done' }, { from: 'Plan', to: 'Build', when: 'done' },
  { from: 'Build', to: 'Checks', when: 'approved' }, { from: 'Build', to: 'Build', when: 'feedback' },
  { from: 'Checks', to: 'Review', when: 'verdict', verdict: 'passed' }, { from: 'Checks', to: 'Build', when: 'verdict', verdict: 'failed', maxTries: 3 },
  { from: 'Review', to: 'Done', when: 'verdict', verdict: 'passed', sources: { board: [{ type: 'move', column: 'Done' }] } },
  { from: 'Review', to: 'Build', when: 'verdict', verdict: 'failed', maxTries: 2 },
  { from: 'Done', to: 'end', when: 'done' },
];
export const BENCH_COMMANDS: Command[] = [
  { name: 'test', impls: [{ workspace: null, command: 'pnpm test' }], menu: true, env: {} },
  { name: 'lint', impls: [{ workspace: 'bench', command: 'pnpm lint' }, { workspace: null, command: 'npm run lint' }], menu: false, env: {} },
  { name: 'deploy', impls: [{ workspace: 'other', command: 'make deploy' }], menu: true, env: {} },
];
export const NOW = new Date('2026-10-01T21:30:00.000Z');
export const benchComb = (stages: Stage[] = BENCH_STAGES): Pick<Config, 'comb' | 'defaultAgent'> =>
  ({ defaultAgent: 'claude', comb: { ...benchConfig('/r').comb, flows: mainFlows(stages, BENCH_TRANSITIONS), commands: BENCH_COMMANDS } });
export const CLAUDE_ARGS = ['--plugin-dir', '/plugins/extra', '--allowedTools', 'Read Bash(npm run test:coverage *)', '--disallowedTools', 'Bash(gh:*)', '--plugin-dir', '/plugins/two'];

/** A parsed config around one workspace `bench` at `repo`; its stages and agent args are replaced after the parse (the routes only read them). */
export function benchConfig(repo: string): Config {
  const parsed = parseConfig(combConfig({ stages: [{ name: 'Todo', from: {} }], workspaces: [{ name: 'bench', path: repo, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', setup: 'RUN pnpm install' }] }));
  return { ...parsed, defaultAgent: 'claude', agentArgs: { ...parsed.agentArgs, claude: CLAUDE_ARGS }, comb: { ...parsed.comb, flows: mainFlows(BENCH_STAGES, BENCH_TRANSITIONS), commands: BENCH_COMMANDS } };
}

export const benchExperiment = (patch: Partial<Experiment> = {}): Experiment =>
  experiment({ workspace: 'bench', seed: { ...experiment().seed, workspace: 'bench', commit: SHA }, ...patch });

export const PR_ROOT = 'b'.repeat(40);
export const PR_URL = 'https://github.com/owner/repo/pull/7';

// The git and gh answers of a benchmark PR's sequence (#477): no branch on origin, three commits after the orphan root, a clean checkout on
// main, gh answering the PR's URL. An override whose key starts a call's line answers that call instead; every other call answers ''.
export function prAnswers(overrides: Record<string, string | Error> = {}): (call: Call) => string | Error {
  const defaults: [string, string][] = [
    ['git -C /work/hive remote get-url origin', 'git@github.com:owner/repo.git\n'], // #1053: the workspace's origin is on GitHub
    ['git rev-list --max-parents=0', `${PR_ROOT}\n`], ['git rev-list --count', '3\n'], ['git rev-parse --short', 'a42b2fc\n'],
    ['git symbolic-ref --short -q HEAD', 'main\n'], ['gh pr create', `${PR_URL}\n`],
  ];
  return (call) => {
    const text = line(call);
    const hit = Object.entries(overrides).find(([prefix]) => text.startsWith(prefix)) ?? defaults.find(([prefix]) => text.startsWith(prefix));
    return hit === undefined ? '' : hit[1];
  };
}

export type StubClient = DaemonClient & { posts: string[] };

/** A run daemon's client (#472) over a fixed snapshot: posts are recorded, and `down` makes every call reject as an unreachable daemon. */
/** The three gate calls of a WatchClient (#1090), pressing nothing: for a fake that never meets a gate. */
export const NO_PRESS: Pick<WatchClient, 'approve' | 'decompositionPreview' | 'writeDecomposition'> = {
  approve: async () => undefined, decompositionPreview: async () => undefined, writeDecomposition: async () => undefined,
};

export function stubClient(snapshot: Snapshot, o: { down?: () => boolean } = {}): StubClient {
  const posts: string[] = [];
  const reach = async (): Promise<void> => { if (o.down?.()) throw new TypeError('fetch failed'); };
  return {
    posts,
    payload: async () => { await reach(); return JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>; },
    state: async () => { await reach(); return snapshot; },
    setAuto: async (itemId) => { await reach(); posts.push(`auto ${itemId}`); },
    setGreen: async () => { await reach(); posts.push('green'); },
    interventions: async () => { await reach(); return []; },
    sleepRuns: async (ptyIds) => { await reach(); posts.push(`sleep ${ptyIds.join(',')}`); },
    continueActivity: async (activityId) => { await reach(); posts.push(`continue ${activityId}`); },
    deleteActivity: async (activityId) => { await reach(); posts.push(`delete ${activityId}`); },
    approve: async (activityId) => { await reach(); posts.push(`approve ${activityId}`); },
    decompositionPreview: async () => { await reach(); return undefined; },
    writeDecomposition: async (activityId, entry) => { await reach(); posts.push(`decomposition ${activityId} ${JSON.stringify(entry)}`); },
  };
}

// Two activities with live stage runs, both stopped by a sleep; a third with nothing a sleep all lists (an empty worker, a free session)
export const SLEEP_SNAP: Snapshot = snap(
  [task(1, 'Build'), task(2, 'Build'), task(3, 'Spec')],
  [worker(1, 'r1'), worker(1, 'r2'), worker(2, 'r3'), worker(3, 'r4', { status: 'empty' }), worker(3, 'r5', { freeSession: true })],
  [{ stopped: true }, { stopped: true }, {}],
);

const UNTIL_MS = 5_000;

/** Waits a macrotask at a time until the check holds: the runner's loops run in the background. Fails instead of hanging, after a time and not a
 * count of turns: an idle loop turns a thousand times in a few milliseconds, before a slow disk has answered the runner's writes. */
export async function until(check: () => boolean): Promise<void> {
  const deadline = performance.now() + UNTIL_MS;
  while (!check()) {
    if (performance.now() > deadline) throw new Error('until: the condition never held');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export interface IoRig {
  io: RunIo; calls: string[]; clients: Map<string, StubClient>;
  watching: Map<string, (end: WatchEnd, heldMs?: number) => void>; watchDeps: Map<string, WatchDeps>; tasksOf: Map<string, WatchTask[]>;
}

/** RunIo with no process, no git and no file (#472): runs are tok1, tok2, … in prepare order, every watch waits for the test's end() or its
 *  signal, and every client answers `snapshot` unless `down` says its home is gone. */
export function stubIo(hiveDir: string, o: { snapshot?: Snapshot; down?: (home: string) => boolean; stageUsage?: StageUsage[] } = {}): IoRig {
  const calls: string[] = [];
  const clients = new Map<string, StubClient>();
  const watching = new Map<string, (end: WatchEnd, heldMs?: number) => void>();
  const watchDeps = new Map<string, WatchDeps>();
  const tasksOf = new Map<string, WatchTask[]>();
  let drawn = 0;
  const io: RunIo = {
    prepareExperiment: async () => { calls.push('prepareExperiment'); },
    prepareRun: async (_experiment, arm, round) => {
      drawn += 1;
      const token = `tok${drawn}`;
      calls.push(`prepareRun ${arm.id} r${round}`);
      return run(token, { armId: arm.id, round, status: 'queued', home: join(hiveDir, 'benchmark', 'exp-1', 'runs', token), branch: `work/${token}` });
    },
    boot: async (home) => ({ home, address: { port: 1, secret: 's' }, child: fakeChild().child }),
    stop: async (running, nested) => { calls.push(['stop', running.token, ...nested].join(' ')); },
    client: (home) => {
      const client = stubClient(o.snapshot ?? snap([]), { down: () => o.down?.(home) ?? false });
      clients.set(home, client);
      return client;
    },
    watch: (token, tasks, deps) => new Promise((resolve) => {
      watchDeps.set(token, deps);
      tasksOf.set(token, tasks);
      const end = (e: WatchEnd, heldMs = 0): void => { watching.delete(token); resolve({ end: e, watch: startWatch(tasks), heldMs }); };
      watching.set(token, end);
      deps.signal?.addEventListener('abort', () => end({ outcome: 'aborted' }), { once: true });
    }),
    savedState: async () => snap([]),
    diff: async () => ({ files: 2, insertions: 10, deletions: 1 }),
    stageUsage: async () => o.stageUsage ?? [],
    interventions: async () => [],
    report: async () => { calls.push('report'); },
  };
  return { io, calls, clients, watching, watchDeps, tasksOf };
}
