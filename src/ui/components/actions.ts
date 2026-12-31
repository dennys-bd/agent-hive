// Every dashboard action: same route and body as before, a toast instead of the error bar.
import { runRefusalToast } from '@/components/run-refusal-toast';
import type { RunKind } from '../../task-runs';
import { activityOf } from '../../activities';
import { localKey } from '@/lib/activities';
import { taskLabel, resolveWorkspace } from '../../tasks';
import { commandChannel, lineChannel } from '../../console';
import type { RunRequest } from '../../run-request';
import { flowOf } from '../../flows';
import type { DocumentKind, Flow, Task, OpenResult, SessionRef, State } from '../../types';
import type { OpenConsole } from '@/hooks/use-console';
import type { OpenRun, RunTab } from './terminal-tabs';
import { sendJson, WriteCancelled } from '../lib/api.js';
import { sessionPath } from '../lib/copy-targets.js';
import { shownSize } from '../lib/xterm-setup.js';

/** The answer's body on success, undefined (never a rejection) on failure: the toast already carries the error; a cancelled intervention (#469) says nothing. Most callers ignore the
 * body (`void act(path)`); POST /open's caller reads it to attach the run it started (#249). */
export function act<T = void>(path: string, body?: unknown, method: 'POST' | 'PUT' | 'DELETE' = 'POST'): Promise<T | undefined> {
  return sendJson<T>(method, path, body)
    .catch((err: Error) => {
      if (!(err instanceof WriteCancelled)) runRefusalToast(err); // #469: a cancel is the user's choice, not an error
      return undefined;
    });
}

/** The copy of a task's document (#1262): POST tries it again, DELETE closes its failure. */
export const copyPath = (taskId: string, kind: DocumentKind): string => `/tasks/${encodeURIComponent(taskId)}/documents/${kind}/copy`;

/** act, then `done` only when the server took it: a refusal is act's toast and nothing more (#457). `body`: a continue's grid (#808). */
export function actThen(path: string, done?: () => void, body?: unknown): Promise<void> {
  return act<unknown>(path, body).then((answer) => { if (answer !== undefined) done?.(); });
}

/** Focus instead of open (#554): inside the viewer, the detached window that holds the tab `key` names comes forward, and `open` runs only
 * when no window holds it or the ask fails. A plain browser has no windows, so it opens at once. The ask is made before this returns; a
 * partial bridge's throw counts as no window, as a rejection does. */
export function focusOrOpen(activity: string, key: string, open: () => void): void {
  const bridge = window.hive;
  if (!bridge) {
    open();
    return;
  }
  void new Promise<boolean>((resolve) => resolve(bridge.focusTab(activity, key))).catch(() => false).then((isFocused) => {
    if (!isFocused) open();
  });
}

/** A run's terminal button (#283): its tab's detached window when one holds it (#554), else `open`: the dock's run opener, a task's run shown
 * in the center as its activity (#457), or the panel's openTab for a chip dropped there (#340). Keyed by the run's activity and its pty id. */
export function focusRun(tab: RunTab, open?: OpenRun): void {
  const activity = tab.task ?? (tab.project === undefined ? undefined : localKey(tab.project));
  if (activity === undefined) open?.(tab);
  else focusOrOpen(activity, tab.ptyId, () => open?.(tab));
}

/** What POST /tasks/:id/open and .../sessions/:id/open answer with (#249): the run it started, attached at once, no extra click on
 * terminal. No ptyId (a spawn failure; the error bar already shows it through spawnFailed): nothing. */
export function attachRun(result: OpenResult, task: Task, kind: RunKind, open?: OpenRun): void {
  if (!result.ptyId) return;
  focusRun({ ptyId: result.ptyId, kind, task: task.item.itemId, title: taskLabel(task) }, open);
}

/** Continues a task's kept session in a new run through the task's open route (#614), the run opening as a tab of the task's activity (#249):
 * a sleeping line's click, and the close-tab notice's reabrir once the run is asleep. A refusal is act's toast. */
export function continueTaskSession(task: Task, ref: SessionRef, open?: OpenRun, onNoRun?: () => void): void {
  void act<OpenResult>(`${sessionPath(ref)}/open`, { size: shownSize() }).then((result) => {
    if (result?.ptyId) attachRun(result, task, 'session', open);
    else onNoRun?.(); // a refusal or a spawn that answered no run (#672)
  });
}

/** Starts a command of the workspace (#300) or a typed line (#972) in an activity: POST /run, then the console switches to its channel and the
 * new run (#353), the drawer as it was; no terminal tab. True when the server took it: a refusal is act's toast, and a spawn failure, in the
 * error bar, answers no run and shows none. workspace: the one the server keys the channel by. */
export async function runInActivity(activityId: string, workspace: string | undefined, ask: RunRequest, openConsole?: OpenConsole): Promise<boolean> {
  const result = await act<OpenResult>(`/activities/${encodeURIComponent(activityId)}/run`, { ...ask, size: shownSize() });
  if (result?.ptyId !== undefined && workspace !== undefined) {
    const channel = 'command' in ask ? commandChannel(workspace, ask.command) : lineChannel(workspace);
    openConsole?.(channel.id, result.ptyId);
  }
  return result !== undefined;
}

/** A workspace's run command on a task (#300), in its live activity's worktree (#629). The channel is the workspace the task resolves to. */
export function runCommand(task: Task, state: Pick<State, 'workspaces' | 'sourceWorkspaces' | 'activities' | 'activityRecords' | 'tasks'>, command: string, openConsole?: OpenConsole): void {
  const live = activityOf(state, task.item.itemId);
  if (live) void runInActivity(live.id, resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks), { command }, openConsole);
}

/** A stage a task may move to and its move (#164, #916). */
export interface StageMove { stage: string; move(): void }

/** The moves a task may make, by flow (#1176): its own flow's other stages, then one named group per other flow in the comb's order. A task in no
 * flow has every flow as an other one. The task menu's mover para › and the exhausted block's mover para… list them. */
export interface StageMoves { own: StageMove[]; others: { flow: string; moves: StageMove[] }[] }

export function stageMoves(task: Task, state: Pick<State, 'flows'>): StageMoves {
  const path = `/tasks/${encodeURIComponent(task.item.itemId)}/move-to`;
  const movesOf = (flow: Flow): StageMove[] => flow.stages.filter((s) => s.name !== task.stage).map((s) => ({ stage: s.name, move: () => void act(path, { stage: s.name }) }));
  const own = flowOf(state.flows, task.stage);
  return { own: own ? movesOf(own) : [], others: state.flows.filter((f) => f !== own).map((f) => ({ flow: f.name, moves: movesOf(f) })).filter((g) => g.moves.length > 0) };
}
