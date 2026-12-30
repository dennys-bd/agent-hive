import type { Machine, MachineFor } from './machine.js';
import type { Express, Request, Response } from 'express';
import { canDiff } from './task-runs.js';
import { worktreeRows } from './tasks.js';
import { nestedStatus } from './worktree-nested.js';
import { taskWorkspace, workspaceByName } from './config.js';
import { diffBase } from './diff.js';
import { workspaceBase } from './fork.js';
import { type ConsoleStore, orphanTeardownRunId } from './console.js';
import type { Logger } from './log.js';
import { activityOf, keptActivity, worktreeOwner } from './activities.js';
import type { PtyHost } from './pty-host.js';
import { removeInRun } from './task-setup.js';
import { unavailableRefusal, whenAvailable } from './machines.js';
import { refuse } from './server-tasks.js';
import { LOCAL_MACHINE, type Activity, type Task, type Config, type Effect, type HiveEvent, type Language, type State, type Workspace, type WorktreeRow } from './types.js';
import { taskDir, listWorktrees, wordsOf } from './worktree.js';
import { cleanWorktree, removeWorktree } from './worktree-remove.js';
import { refusalOf, UNEXPECTED } from './worktree-base.js';
import { strandedRows } from './worktree-stranded.js';
import type { FactLog } from './facts.js';

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const NOT_LISTED_MESSAGE = 'worktree desconhecida'; // git lists no worktree with that slug under .hive/worktrees
const REMOVING_MESSAGE = 'worktree em remoção'; // a removal of this slug is still running git
const TASK_OWNED_MESSAGE = "use the task's remove"; // a task's worktree goes through /activities/:id/delete and its deleting mark (#182, #629)
const UNKNOWN_WORKSPACE_MESSAGE = 'unknown workspace';

export interface WorktreeRouteDeps {
  machineFor: MachineFor; // #158: the activity's machine; #932: a workspace's own
  log: Pick<Logger, 'info' | 'error'>;
  language(): Language; // #1320: the teardown's, for a RUN step its machine cannot run
  /** The workspace is read at call time: a POST /settings may have moved it (#202). baseBranch: what the activities' worktree line counts from (#586). */
  requireLive(res: Response): { state: State; runtime: { config: Pick<Config, 'comb' | 'baseBranch'>; promptsDir: string } } | undefined;
  ptys: Pick<PtyHost, 'adopt' | 'subscribe'>; // the teardown's console run (#654)
  consoleStore: Pick<ConsoleStore, 'begin' | 'append' | 'end'>;
  dispatch(event: HiveEvent): Promise<Effect[]>; // #861: a removed worktree's kept activity is marked gone, so pruneWork lets it go
  facts?: Pick<FactLog, 'write'>; // #742: the teardown's worktree.step
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** One workspace's GET /worktrees rows (#181, #653): git's listing, the task that owns each slug, and the nested worktrees in it. The
 * holdings read (#750) answers the same rows, so the removal dialog removes them through the same routes. */
export async function workspaceRows(machine: Pick<Machine, 'exec' | 'fs' | 'paths'>, workspace: Workspace, state: State): Promise<WorktreeRow[]> {
  const rows = worktreeRows(await listWorktrees(machine, workspace.path), state, workspace.name);
  return Promise.all(rows.map(async (row): Promise<WorktreeRow> => ({ ...row, nested: await nestedStatus(machine, workspace, row.path) })));
}

// The Settings tab's worktrees (#181). Read from git on demand and never kept in the state: the tab asks when it opens and after each
// action. A removal here touches no task, so nothing is dispatched; the log says what happened.
export function registerWorktreeRoutes(app: Express, deps: WorktreeRouteDeps): void {
  const { machineFor, requireLive } = deps;
  app.get('/worktrees', async (_req: Request, res: Response) => {
    const current = requireLive(res);
    if (!current) return;
    try {
      // every workspace, in config order (#179), each on its machine (#932); one whose machine is unavailable lists nothing, any other
      // failure is the 500 with git's words
      const perWorkspace = await Promise.all(current.runtime.config.comb.workspaces.map((workspace) => whenAvailable(() => workspaceRows(machineFor(workspace), workspace, current.state), [])));
      // #747: then the stranded task activities' worktrees, under their removed workspace; each failure drops only its own rows. A configured
      // workspace that shares the repo lists the same folder: a live task's row wins (a stale activity must never post its delete there),
      // while a row no task owns gives way to the stranded one, which knows its task
      const configured = perWorkspace.flat();
      const owned = new Set(configured.filter((row) => row.task !== undefined).map((row) => row.path));
      const host = machineFor({ machine: LOCAL_MACHINE }); // #932: strandedRows reads the host's disk, and its stand-in workspaces are local
      const stranded = (await strandedRows(host, current.state, current.runtime.config)).filter((row) => !owned.has(row.path));
      const strandedPaths = new Set(stranded.map((row) => row.path));
      res.json([...configured.filter((row) => !strandedPaths.has(row.path)), ...stranded]);
    } catch (err) {
      res.status(HTTP_SERVER_ERROR).json({ error: errorMessage(err) }); // git's own words: not a repo, a broken listing
    }
  });
  registerRemoveRoute(app, deps);
  registerBranchesRoute(app, deps);
  registerActivityWorktreesRoute(app, deps);
}

// What each workspace's checkout has out (redesign 08), for the terminal picker's rows: read from git on demand like the worktrees. A
// checkout git cannot read, or a detached one, answers null rather than failing the whole list.
function registerBranchesRoute(app: Express, { machineFor, requireLive }: WorktreeRouteDeps): void {
  app.get('/workspaces/branches', async (_req: Request, res: Response) => {
    const current = requireLive(res);
    if (!current) return;
    const rows = await Promise.all(current.runtime.config.comb.workspaces.map(async (workspace) => {
      const branch = await machineFor(workspace).exec('git', ['-C', workspace.path, 'branch', '--show-current']).then(({ stdout }) => stdout.trim() || null, () => null); // #932: on its machine
      return { name: workspace.name, branch };
    }));
    res.json(rows);
  });
}

type WorktreeState = { itemId: string; changed: number; ahead: number; nested?: WorktreeRow['nested'] };

const WORKTREE_READS = 4; // tasks read at once: each runs three git processes, and a Stop re-reads them all

// `run` over `items` with at most `limit` in flight, answers in the items' order
async function mapLimited<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await run(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// One task's worktree state (#586). The path comes from the slug (taskDir), never from the activity's worktree path, which a hook posts; the base is the
// diff's own, so ↑N and the diff tab agree, and it goes after --end-of-options. core.fsmonitor=false: the worktree's config could name a
// monitor command that a status would run.
interface Work { task: Task; activity: Activity }

async function worktreeState({ task, activity }: Work, config: Pick<Config, 'comb' | 'baseBranch'>, machine: Machine): Promise<WorktreeState | undefined> {
  const { exec } = machine;
  const workspace = taskWorkspace(config, task);
  if (!workspace) return undefined;
  const dir = taskDir(machine.paths, workspace.path, activity);
  const git = async (...args: string[]): Promise<string> => (await exec('git', ['-C', dir, ...args])).stdout;
  const base = await diffBase(task, activity, workspaceBase(config, workspace), dir, 'worktree', exec);
  const status = await git('-c', 'core.fsmonitor=false', 'status', '--porcelain');
  const ahead = await git('rev-list', '--count', '--end-of-options', `${base.commit}..HEAD`);
  return { itemId: task.item.itemId, changed: status.split('\n').filter((line) => line !== '').length, ahead: Number(ahead.trim()) };
}

// #1393: the finish confirm's row: what a deletion would lose in the nested repos too
async function withNested(row: WorktreeState | undefined, { task, activity }: Work, config: Pick<Config, 'comb'>, machine: Machine): Promise<WorktreeState | undefined> {
  const workspace = row && taskWorkspace(config, task);
  return row && workspace ? { ...row, nested: await nestedStatus(machine, workspace, taskDir(machine.paths, workspace.path, activity)) } : row;
}

// Each activity's worktree line (#586): files changed and commits ahead, for every task with a worktree on disk or on the checkout (#444).
// Read from git on demand like the branches, never kept; a task git cannot read answers no row rather than failing the whole list.
function registerActivityWorktreesRoute(app: Express, { machineFor, requireLive }: WorktreeRouteDeps): void {
  app.get('/activities/worktrees', async (req: Request, res: Response) => {
    const current = requireLive(res);
    if (!current) return;
    const { config } = current.runtime;
    const only = typeof req.query.task === 'string' ? req.query.task : undefined; // #1393: one task's row, read as its confirm opens
    const asked = only === undefined ? current.state.tasks : current.state.tasks.filter((task) => task.item.itemId === only);
    const tasks = asked.flatMap((task): Work[] => {
      const activity = activityOf(current.state, task.item.itemId);
      return activity && (activity.local || canDiff(task, activity, 'worktree')) ? [{ task, activity }] : [];
    });
    const read = async (work: Work): Promise<WorktreeState | undefined> => {
      const machine = machineFor(work.activity);
      const row = await worktreeState(work, config, machine);
      return only === undefined ? row : withNested(row, work, config, machine);
    };
    const rows = await mapLimited(tasks, WORKTREE_READS, (work) => read(work).catch(() => undefined));
    res.json(rows.filter((row) => row !== undefined));
  });
}

// A worktree no task owns (#181). The slug reaches git's argv and a path, so only a slug git itself lists as a direct child of
// .hive/worktrees is accepted, and the branch passed on is the one git lists there (the fallback both functions take is never read: the
// path is listed). Without a literal force: true it is the delete activity stage's git, all or nothing, and a refusal is the expected 200 the UI
// turns into the force popup; with it, the forced removal, whose failure is a 500. There is no task to mark deleting. Either way a teardown
// run (#654) says what happened to the workspace's teardown.
function registerRemoveRoute(app: Express, deps: WorktreeRouteDeps): void {
  const removing = new Set<string>(); // <workspace>/<slug> whose git is running: a second click must not race the first
  app.post('/worktrees/:workspace/:slug/remove', async (req: Request, res: Response) => {
    if (!deps.requireLive(res)) return;
    const workspace = req.params.workspace as string;
    const slug = req.params.slug as string;
    const key = `${workspace}/${slug}`;
    if (removing.has(key)) {
      res.status(HTTP_CONFLICT).json({ error: REMOVING_MESSAGE });
      return;
    }
    removing.add(key);
    try {
      await removeOrphan(req, res, deps, workspace, slug);
    } finally {
      removing.delete(key);
    }
  });
}

// The removal itself (#181, #654) in a teardown run labelled by the slug: the teardown between git's checks and the remove, or the forced
// removal, which runs none. A failing step rejects as git's refusal does.
function removeListed(deps: WorktreeRouteDeps, workspace: Workspace, slug: string, branch: string, force?: { promptsDir: string }): Promise<void> {
  const target = { id: orphanTeardownRunId(workspace.name, slug), label: slug, workspace, force: force !== undefined };
  const machine = deps.machineFor(workspace); // #932: the workspace's own machine
  return removeInRun(machine, deps, target, (before) => (force
    ? removeWorktree(machine, workspace.path, { slug }, branch, force.promptsDir, workspace.nestedRepos)
    : cleanWorktree(machine, workspace.path, { slug }, branch, before, { nested: workspace.nestedRepos }))); // #653
}

async function removeOrphan(req: Request, res: Response, deps: WorktreeRouteDeps, name: string, slug: string): Promise<void> {
  const { log, requireLive } = deps;
  const before = requireLive(res);
  if (!before) return;
  const workspace = workspaceByName(before.runtime.config, name); // a name from the URL is only looked up, never a path (#179)
  if (!workspace) {
    res.status(HTTP_NOT_FOUND).json({ error: UNKNOWN_WORKSPACE_MESSAGE });
    return;
  }
  const repo = workspace.path;
  const { promptsDir } = before.runtime;
  let listed: Pick<WorktreeRow, 'slug' | 'branch'> | undefined;
  try {
    listed = (await listWorktrees(deps.machineFor(workspace), repo)).find((w) => w.slug === slug); // #932: on the workspace's machine
  } catch (err) {
    const unavailable = unavailableRefusal(err, workspace.machine);
    if (unavailable) return refuse(res, unavailable);
    res.status(HTTP_SERVER_ERROR).json({ error: errorMessage(err) });
    return;
  }
  const current = requireLive(res); // read again after git: a task that took the slug meanwhile wins
  if (!current) return;
  if (!listed) {
    res.status(HTTP_NOT_FOUND).json({ error: NOT_LISTED_MESSAGE });
    return;
  }
  if (worktreeOwner(current.state, name, slug) !== undefined) {
    res.status(HTTP_CONFLICT).json({ error: TASK_OWNED_MESSAGE });
    return;
  }
  const force = (req.body as { force?: unknown } | undefined)?.force === true; // only a literal true forces
  const branch = listed.branch ?? ''; // detached: no branch to delete, and git's null wins over this fallback
  try {
    await removeListed(deps, workspace, slug, branch, force ? { promptsDir } : undefined);
  } catch (err) {
    log.info(`worktreeKept ${slug}`);
    if (!force) return void res.json({ removed: false, refused: refusalOf(err, log, `worktreeRemove ${slug}`) });
    log.error(`worktreeRemove ${slug} forced: ${wordsOf(err)}`);
    res.status(HTTP_SERVER_ERROR).json({ error: UNEXPECTED }); // #660: git's words are in hive.log
    return;
  }
  log.info(`worktreeRemoved ${slug}`);
  const kept = keptActivity(current.state, name, slug); // #861: the activity kept for this worktree goes with it
  if (kept !== undefined) await deps.dispatch({ type: 'worktreeGone', activityId: kept.id });
  res.json({ removed: true });
}
