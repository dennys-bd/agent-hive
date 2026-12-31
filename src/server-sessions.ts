import type { Express, Request, Response } from 'express';
import { activityOf, isLocalActivityId, localWorkspaceOf, taskOfActivity } from './activities.js';
import { activityParam, keptTarget, liveTarget } from './activity-routes.js';
import { knownAgent, liveDefaultAgent } from './agents.js';
import { askedLaunch } from './launch-options.js';
import { runRequest } from './run-request.js';
import { canRunCommand } from './task-runs.js';
import { continuable } from './tasks.js';
import { taskWorkspace, noWorkspaceReason, noWorkspaceFields, workspaceByName } from './config.js';
import { copyPending, continuableLocal } from './local-sessions.js';
import { answerOpen, type LiveView, type TaskRouteDeps, openTask, workspaceOf, type Refusal, refuse } from './server-tasks.js';
import { needRefusal } from './machine-refusals.js';
import { tIn } from './ui/i18n.js';
import { adoptTranscript, findTranscript } from './transcript.js';
import { sizeIn, type TerminalSize } from './terminal-wire.js';
import { runners } from './agents/registry.js';
import { cwdsOf } from './server-exit.js';
import { treeMachine, treeRoot } from './server-tree.js';
import type { MachineFor } from './machine.js';
import { pathFs } from './machine-fs.js';
import { treeFolder } from './tree-paths.js';
import { AGENT_IDS, type Activity, type ActivityRecord, type HiveEvent, type Task, type Session, type State, type Workspace } from './types.js';
import { workDir } from './worktree.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const UNKNOWN_TASK_MESSAGE = 'tarefa desconhecida';
const DELETING_MESSAGE = 'atividade sendo excluída';
const NOT_CONTINUABLE_MESSAGE = 'sessão já aberta ou desconhecida';
const NO_WORKTREE_MESSAGE = 'a worktree desta sessão não existe mais';
const NO_TRANSCRIPT_MESSAGE = 'O histórico desta sessão não existe mais';
const NO_RUN_WORKTREE_MESSAGE = 'tarefa sem worktree'; // #300: a task without one has no work to try
const UNKNOWN_WORKSPACE_MESSAGE = 'workspace desconhecido'; // #292, #587
const AGENT_KIND_MESSAGE = `kind precisa ser um destes agentes: ${AGENT_IDS.join(', ')}`; // #925
export const FOLDER_BODY_MESSAGE = 'folder must be a non-empty string'; // #818
export const COPY_PENDING_MESSAGE = 'uma cópia desta sessão ainda está abrindo'; // copyPending (#587)

type OpenDeps = Pick<TaskRouteDeps, 'requireLive' | 'dispatch' | 'started' | 'log' | 'language' | 'plugin' | 'machineFor'>;

/** The session the sidebar asks to open (#208), or why openSession would ignore it, in the order the user would ask. A blocked task opens
 * (#491): a blocker holds the stage run only. */
function openable(state: State, record: ActivityRecord, id: string): { task: Task; session: Session } | Refusal {
  const task = taskOfActivity(state, record.id);
  if (!task) return { status: HTTP_NOT_FOUND, message: UNKNOWN_TASK_MESSAGE };
  const itemId = task.item.itemId;
  const activity = activityOf(state, itemId);
  if (activity?.deleting) return { status: HTTP_CONFLICT, message: DELETING_MESSAGE }; // git is removing its worktree (#182)
  const session = continuable(task, state).find((s) => s.id === id && record.sessions.some((r) => r.id === id));
  if (!session) return { status: HTTP_CONFLICT, message: NOT_CONTINUABLE_MESSAGE };
  const noWorktree = activity?.worktree === undefined || activity.worktreeGone === true;
  return !session.repo && noWorktree ? { status: HTTP_CONFLICT, message: NO_WORKTREE_MESSAGE } : { task, session };
}

// Where a run starts (#300, #972): a task's live worktree, never created here, unlike /open; or a local activity's checkout. Its workspace, or
// why nothing can run there
function runWorkspace({ state, runtime }: LiveView, { activity, task }: { activity: Activity; task?: Task }): Workspace | Refusal {
  if (!task) return workspaceByName(runtime.config, activity.workspace) ?? { status: HTTP_NOT_FOUND, message: UNKNOWN_WORKSPACE_MESSAGE };
  const opened = openTask(state, task.item.itemId);
  if ('status' in opened) return opened;
  if (!canRunCommand(opened.task, opened.activity)) return { status: HTTP_CONFLICT, message: NO_RUN_WORKTREE_MESSAGE };
  return workspaceOf(runtime.config, opened.task);
}

// A command enabled in the activity's workspace (#300, #511) or a typed line (#972): a terminal running it, answered like /open so the page
// attaches it at once. The pool looks a command's name up again when it starts the run.
function registerRunRoute(app: Express, deps: Pick<TaskRouteDeps, 'requireLive' | 'dispatch' | 'started' | 'machineFor' | 'language'>): void {
  app.post('/activities/:id/run', async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    const target = liveTarget(current.state, activityParam(req));
    if ('status' in target) return refuse(res, target);
    const { activity, task } = target;
    const workspace = runWorkspace(current, target);
    if ('status' in workspace) return refuse(res, workspace);
    const asked = runRequest(req.body, current.runtime.config.comb.commands, workspace.name, deps.language());
    if ('status' in asked) return refuse(res, asked);
    const need = needRefusal(deps.machineFor(activity), workspace.name, deps.language()); // #1320
    if (need) return refuse(res, need);
    const event: HiveEvent = task
      ? { type: 'openTerminal', activityId: activity.id, ...asked }
      : { type: 'openLocalTerminal', workspace: workspace.name, cwd: workspace.path, ...asked };
    await answerOpen(deps, await deps.dispatch(event, sizeIn(req.body)), res);
  });
}

// The files tree's open in the integrated terminal (#818): a folder of the tree, relative, checked as a drop's folder is, as its real path;
// undefined without one, where every shell opened before
async function shellFolder(current: LiveView, id: string, raw: unknown, machineFor: MachineFor): Promise<string | Refusal | undefined> {
  const { folder } = (raw ?? {}) as { folder?: unknown };
  if (folder === undefined) return undefined;
  if (typeof folder !== 'string' || folder === '') return { status: HTTP_BAD_REQUEST, message: FOLDER_BODY_MESSAGE };
  const root = treeRoot(current.state, current.runtime.config, id, machineFor);
  return typeof root === 'string' ? treeFolder(root, folder, pathFs(treeMachine(current.state, id, machineFor))) : root;
}

// A shell (#292, #629): on a local activity, in its workspace's main checkout, from the terminal panel's +; on a task's, a terminal in its worktree.
// With a folder (#818), in that folder of either. Answered like /open, so the page attaches the tab at once (#249). The reducer refuses
// what it cannot open in silence too.
function registerShellRoute(app: Express, deps: Pick<TaskRouteDeps, 'requireLive' | 'dispatch' | 'started' | 'machineFor' | 'language'>): void {
  app.post('/activities/:id/shell', async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    const target = liveTarget(current.state, activityParam(req));
    if ('status' in target) return refuse(res, target);
    const { activity } = target;
    const language = deps.language();
    const need = needRefusal(deps.machineFor(activity), tIn(language, 'refusal.localTerminal'), language); // #1320
    if (need) return refuse(res, need);
    const cwd = await shellFolder(current, activity.id, req.body, deps.machineFor);
    if (typeof cwd === 'object') return refuse(res, cwd);
    if (activity.kind === 'local') {
      const local = workspaceByName(current.runtime.config, activity.workspace); // #696: its checkout is the terminal's start dir
      if (!local) return refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_WORKSPACE_MESSAGE });
      return answerOpen(deps, await deps.dispatch({ type: 'openLocalTerminal', workspace: activity.workspace, cwd: cwd ?? local.path }, sizeIn(req.body)), res);
    }
    const opened = openTask(current.state, target.task?.item.itemId ?? '');
    if ('status' in opened) return refuse(res, opened);
    await answerOpen(deps, await deps.dispatch({ type: 'openTerminal', activityId: activity.id, ...(cwd === undefined ? {} : { cwd }) }, sizeIn(req.body)), res);
  });
}

// A new session in a workspace's local activity (#590), with the new session dialog's picks (#257). A task's activity opens its sessions through /open.
function registerNewLocalRoute(app: Express, deps: Pick<TaskRouteDeps, 'requireLive' | 'dispatch' | 'started' | 'language' | 'plugin' | 'machineFor'>): void {
  app.post('/activities/:id/sessions', async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    const target = liveTarget(current.state, activityParam(req));
    if ('status' in target) return refuse(res, target);
    const { activity } = target;
    if (activity.kind !== 'local') return refuse(res, { status: HTTP_CONFLICT, message: NOT_CONTINUABLE_MESSAGE });
    if (!workspaceByName(current.runtime.config, activity.workspace)) return refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_WORKSPACE_MESSAGE });
    const { kind } = (req.body ?? {}) as { kind?: unknown };
    const agent = knownAgent(kind); // #925: absent = the default agent
    if (kind !== undefined && agent === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: AGENT_KIND_MESSAGE });
    const need = needRefusal(deps.machineFor(activity), activity.workspace, deps.language()); // #1320
    if (need) return refuse(res, need);
    await deps.plugin.ready(); // #316: a store change the dialog just made is offered
    const picked = askedLaunch(req.body, agent ?? liveDefaultAgent(current.state), deps.language(), () => deps.plugin.dir(activity.workspace)); // #257: a Claude model is refused on a default codex too; #316: its workspace's agents
    if ('status' in picked) return refuse(res, picked);
    await answerOpen(deps, await deps.dispatch({ type: 'newLocalSession', activityId: activity.id, ...(agent === undefined ? {} : { agent }), ...picked }, sizeIn(req.body)), res);
  });
}

// A workspace's local session (#587), continued in its checkout with --resume. The reducer refuses in silence what continuableLocal does not
// offer, so the route says why first; the transcript sits in the checkout's own dir, never moved.
async function openLocal(deps: OpenDeps, current: LiveView, activityId: string, sessionId: string, size: TerminalSize | undefined, res: Response): Promise<void> {
  const name = localWorkspaceOf(activityId) ?? '';
  const found = workspaceByName(current.runtime.config, name);
  if (!found) return refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_WORKSPACE_MESSAGE });
  const session = continuableLocal(current.state, name).find((s) => s.id === sessionId);
  if (!session) return refuse(res, { status: HTTP_CONFLICT, message: NOT_CONTINUABLE_MESSAGE });
  const machine = deps.machineFor(current.state.activities.find((a) => a.id === activityId) ?? {});
  const need = needRefusal(machine, name, deps.language()); // #1320
  if (need) return refuse(res, need);
  const dir = runners[session.agent].transcriptDir(machine, found.path);
  if (copyPending(current.state.workers, sessionId, dir)) return refuse(res, { status: HTTP_CONFLICT, message: COPY_PENDING_MESSAGE });
  // #931: no dir is an agent that keeps no transcript per cwd (Codex keeps its rollouts by date, #929): codex resume finds its own
  if (dir !== undefined && (await findTranscript(machine, [found.path], sessionId, session.agent)) === undefined) return refuse(res, { status: HTTP_CONFLICT, message: NO_TRANSCRIPT_MESSAGE });
  await answerOpen(deps, await deps.dispatch({ type: 'openLocalSession', activityId, sessionId }, size), res);
}

// A task's session from the details panel's list (#208), on any task: a free session (#283) resuming it, past the signal, the cap and the
// budget. A worktree session runs in the worktree; a `repo` one in the workspace's main repo, whose transcript dir gets it on its first open.
// The transcript is moved before the dispatch: claude --resume only looks in the dir of its cwd. `record` may be a deleted activity's (#629).
async function openTaskSession(deps: OpenDeps, current: LiveView, record: ActivityRecord, resume: string, size: TerminalSize | undefined, res: Response): Promise<void> {
  const checked = openable(current.state, record, resume);
  if ('status' in checked) return refuse(res, checked);
  const { task, session } = checked;
  const workspace = taskWorkspace(current.runtime.config, task); // workspaceOf's rule (#179)
  if (!workspace) return refuse(res, { status: task.workspace === undefined ? HTTP_BAD_REQUEST : HTTP_CONFLICT, message: noWorkspaceReason(task), ...noWorkspaceFields(task) });
  const activity = activityOf(current.state, task.item.itemId);
  const machine = deps.machineFor(activity ?? workspace); // a kept session's new activity is born on the workspace's machine
  const need = needRefusal(machine, workspace.name, deps.language()); // #1320: before adoptTranscript moves a file
  if (need) return refuse(res, need);
  const dir = workDir(machine.paths, workspace.path, task, activity, record); // a kept session's transcript waits there until adopted (#208, #629)
  if (copyPending(current.state.workers, resume, runners[session.agent].transcriptDir(machine, session.repo ? workspace.path : dir))) {
    return refuse(res, { status: HTTP_CONFLICT, message: COPY_PENDING_MESSAGE });
  }
  if (session.repo && !(await adoptTranscript(machine, dir, workspace.path, resume, session.agent))) {
    return refuse(res, { status: HTTP_CONFLICT, message: NO_TRANSCRIPT_MESSAGE }); // opening would start an empty conversation under that id
  }
  // #586: a worktree session with no transcript would open an empty conversation under its id too; an agent with no dir per cwd (Codex,
  // #931) finds its own, as openLocal skips it
  if (!session.repo && runners[session.agent].transcriptDir(machine, dir) !== undefined && (await findTranscript(machine, await cwdsOf(machine, dir), resume, session.agent)) === undefined) {
    return refuse(res, { status: HTTP_CONFLICT, message: NO_TRANSCRIPT_MESSAGE });
  }
  await answerOpen(deps, await deps.dispatch({ type: 'openSession', activityId: record.id, continueId: resume }, size), res);
}

/** A record's session opened again (#208, #587, #629): `:id` names any record, a deleted activity's too, a local one's in its checkout; a run
 * command (#300), a shell (#292) and a new local session (#590), each on a live activity. */
export function registerSessionRoutes(app: Express, deps: OpenDeps): void {
  app.post('/activities/:id/sessions/:session/open', async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    const kept = keptTarget(current.state, activityParam(req));
    if ('status' in kept) return refuse(res, kept);
    const sessionId = String(req.params.session);
    const size = sizeIn(req.body); // #808: the grid the resumed session's pty is born at
    if (isLocalActivityId(kept.record.id)) return openLocal(deps, current, kept.record.id, sessionId, size, res);
    await openTaskSession(deps, current, kept.record, sessionId, size, res);
  });
  registerRunRoute(app, deps); // POST /activities/:id/run (#300)
  registerShellRoute(app, deps); // POST /activities/:id/shell (#292)
  registerNewLocalRoute(app, deps); // POST /activities/:id/sessions (#590)
}
