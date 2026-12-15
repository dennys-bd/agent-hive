import { AccountError, ptyAccountEnv, refusalLine, type AccountSeam, type RunAccountsStore } from './account-env.js';
import type { Machine, MachineFor, RunInputs, RunSpec } from './machine.js';
import { localWorkspaceOf } from './activities.js';
import { runEnv, workspaceBase } from './fork.js';
import { agentOf, defaultModel, disabledRefusal, ranAgent, runModel } from './agents.js';
import type { AgentRun, RunMcpServer } from './agents/runner.js';
import { runners } from './agents/registry.js';
import { taskBranch } from './task-runs.js';
import { shownBase } from './setup-rows.js';
import { type PrepareHooks, runTaskSetup } from './task-setup.js';
import { withReused } from './worktree-setup.js';
import { branchFor, inFlow, LOCAL_SLUG, slugFor } from './tasks.js';
import { taskWorkspace, noWorkspaceReason, workspaceByName, requireWorkspace } from './config.js';
import { commandChannel, type ConsoleStore } from './console.js';
import { feedConsole } from './console-feed.js';
import { workspaceProtocolPaths, type ProtocolPaths } from './hooks-settings.js';
import { readProtocolText } from './home-hooks.js';
import { hasSkill, launchRun, specializedAgents } from './launch-options.js';
import { stageRunLaunch } from './launch-pick.js';
import type { Logger } from './log.js';
import type { PluginRender } from './plugin-render.js';
import type { PtyHost } from './pty-host.js';
import { recordStageStart } from './restart.js';
import { commandIn } from './run-commands.js';
import type { Runtime } from './server.js';
import { agentPrompt } from './stage-agent.js';
import { renderPrompt, runSession, stackedPrLine, verdictsLine, withHandoff } from './spawn.js';
import { wakeDir } from './shell-procs.js';
import { ensureTerminalsDir, readScrollback, scrollbackPath } from './terminal-files.js';
import type { Activity, AgentId, Config, Task, TaskBase, Stage, Effect, HiveEvent, Language, Terminal, Workspace } from './types.js';
import type { PtyPool } from './ptys.js';
import type { TerminalSize } from './terminal-wire.js';
import { prepareNested } from './worktree-nested.js';
import { taskDir, ensureCheckout, ensureWorktree } from './worktree.js';
import type { FactLog } from './facts.js';
import { agentCheck, type RunPlace, runRefusal } from './wsl/distro-status.js';
import type { SpawnedRun } from './benchmark/startup-guard.js';

// How a run starts (#283, #251), out of server.ts, which was over 900 lines: the stage run and the user's own session.

type SessionEffect = Extract<Effect, { type: 'spawnSession' }>;

// Where the user's own session runs (#164, #283, #587): a task's worktree or checkout, the main repo for a repo session (#208), a workspace's
// checkout for a local session; in that workspace, whose env the launch resolves (#738, #854). The reason instead when it is gone.
function sessionPlace(config: Runtime['config'], { activity, task, continues, repo }: SessionEffect, paths: Machine['paths']): { cwd: string; slug: string; workspace: Workspace } | { refusal: string } {
  if (activity.kind === 'local' || task === undefined) {
    const local = workspaceByName(config, activity.workspace);
    return local ? { cwd: local.path, slug: LOCAL_SLUG, workspace: local } : { refusal: `workspace "${activity.workspace}" não existe mais` };
  }
  const resolved = taskWorkspace(config, task);
  if (!resolved) return { refusal: noWorkspaceReason(task) };
  const inRepo = continues && repo === true; // its worktree was removed (#208); the effect says so, since it carries no state (#629)
  return { cwd: inRepo ? resolved.path : taskDir(paths, resolved.path, activity), slug: workSlug(activity, task), workspace: resolved };
}

// A task's activity is born with its slug (#629); the task's own is what it would have been
const workSlug = (activity: Activity, task: Task): string => activity.slug ?? slugFor(task.item);

/** The protocol files a run on `task` is told (#167, #797): its workspace's, with that workspace's memory under the protocol; the global ones
 * for a task whose workspace does not resolve. */
export function taskProtocol(home: string, runtime: Pick<Runtime, 'config' | 'protocol'>, task: Task): ProtocolPaths {
  const workspace = taskWorkspace(runtime.config, task);
  return workspace ? workspaceProtocolPaths(home, workspace.name) : runtime.protocol;
}

export interface SpawnerDeps {
  machineFor: MachineFor; // #158: the activity's machine
  pool: Pick<PtyPool, 'start' | 'started'>;
  log: Pick<Logger, 'info' | 'error'>;
  dispatch(event: HiveEvent): Promise<Effect[]>;
  exitOf(ptyId: string): Promise<HiveEvent>; // #586: the run's exit event, its transcript check made (server-exit.ts)
  fail(context: string, err: unknown): Promise<void>;
  accountEnv: AccountSeam; // #953: the seam bound to the live selection and the credential store (server.ts)
  runAccounts: Pick<RunAccountsStore, 'set' | 'drop'>; // #953: the run's accounts, under its pty
  isLive(ptyId: string): boolean; // the worker still holds this run (#299): a Stop during the setup freed it
  ptys: Pick<PtyHost, 'has' | 'subscribe' | 'adopt'>; // a run command's output (#353) and a worktree setup's (#351) reach the console through the pty host
  consoleStore: Pick<ConsoleStore, 'begin' | 'append' | 'end'>;
  language(): Language; // #946: the words of a refusal on a distro: the config's language, else the system's
  home: string; // #696: where a terminal's ring lives (its history is the machine's, #947); #797: the protocol files
  facts?: Pick<FactLog, 'write'>; // #742: the worktree setup's worktree.step
  plugin: Pick<PluginRender, 'dir' | 'ready'>; // #316: the workspace's plugin folder, once the renders queued so far have landed
  externalMcp(config: Config, workspace: string): Promise<readonly RunMcpServer[]>; // #333: the external MCP servers a run of this workspace gets, header values resolved
  startup?: (run: SpawnedRun) => void; // #1083: a live benchmark run's guard on a stage run's startup; absent in a normal Hive
}

type SpawnEffect = Extract<Effect, { type: 'spawn' }>;

export interface RunSpawner {
  spawn(runtime: Runtime, effect: SpawnEffect, size?: TerminalSize): Promise<void>;
  spawnSession(runtime: Runtime, effect: SessionEffect, size?: TerminalSize): Promise<void>;
  spawnTerminal(runtime: Runtime, effect: Extract<Effect, { type: 'spawnTerminal' }>, size?: TerminalSize): Promise<void>; // #808: size, the page's grid
  recordStart(runtime: Runtime, activity: Activity, task: Task, stage: string): Promise<void>;
  abortSetup(ptyId: string): void; // a Stop's kill during the run's worktree setup (#351): its running step dies, the setup fails with stopped
  prepare(runtime: Runtime, activity: Activity, task: Task, ptyId: string): Promise<string>; // #755: a commands stage's worktree, as a spawn prepares it, its setup included
}

// The stacked-PR line when the popup asked for it (#131): every run of the task is told, its stage prompt or a handover's (#134)
const stackedLine = (base?: TaskBase): string => (base?.tellWorker ? stackedPrLine(base.ref) : '');

/** The rendered stage prompt with the task's result (#99), the verdicts line (#134) and the stacked-PR line when the popup asked for it (#131): what every stage run
 * (spawn or continuation) is told, so the line follows the task through every stage. How to end the stage is not here: it is the
 * protocol, handed to the agent at launch (#167). */
export const stagePrompt = (stage: Stage, task: Task, result?: Record<string, unknown>, base?: TaskBase): string =>
  renderPrompt(agentPrompt(stage) ?? '', task.item, result) + verdictsLine(stage) + stackedLine(base); // #710: a skill stage's /hive:<skill>

/** Continue's prompt (#283): the session already holds the stage's prompt and its launch the protocol (#167), so a fixed English line is enough. */
export const CONTINUE_PROMPT = 'You were stopped in the middle of this stage. Continue from where you left off.';

// What a spawn is told (#283, #134): a handover's prompt, composed by the transition, with the stacked-PR line; else the stage's prompt for a
// stage run and Continue's line for a resume.
const ownPrompt = ({ run, stage, activity, task, prompt, result }: SpawnEffect): string => {
  if (prompt !== undefined) return prompt + stackedLine(activity.base);
  return run === 'continue' ? CONTINUE_PROMPT : stagePrompt(stage, task, result, activity.base);
};
// A handoff stage's new session reads the previous stage's handoff first (#692)
const runPrompt = (effect: SpawnEffect): string => withHandoff(ownPrompt(effect), effect.stage, effect.result, effect.session);

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// #317: a run's plugin folder, its workspace's rendered one once the renders queued so far have landed (#316); why it cannot start when there
// is none. A raw copy would hold no loadable skill, so there is no fallback
async function pluginFolder(plugin: Pick<PluginRender, 'dir' | 'ready'>, workspace: string): Promise<{ pluginDir: string } | { refusal: string }> {
  await plugin.ready();
  try {
    return { pluginDir: plugin.dir(workspace) };
  } catch (err) {
    return { refusal: errorMessage(err) };
  }
}

// Where the user's own session runs and the plugin folder its picks read (#317, #257), or why it cannot start
async function sessionRun(config: Runtime['config'], effect: SessionEffect, plugin: Pick<PluginRender, 'dir' | 'ready'>, paths: Machine['paths']): Promise<{ cwd: string; slug: string; workspace: Workspace; pluginDir: string } | { refusal: string }> {
  const place = sessionPlace(config, effect, paths);
  if ('refusal' in place) return place;
  const folder = await pluginFolder(plugin, place.workspace.name);
  return 'refusal' in folder ? folder : { ...place, ...folder };
}

// #808: the page's grid on a launch, and no `size: undefined` key when it sent none: the host's fallback applies
const sized = (size?: TerminalSize): Pick<RunSpec, 'size'> => (size === undefined ? {} : { size });

// #710: a skill stage whose skill its workspace's folder lacks never starts, as a lost specialized agent does (#257)
const skillRefusal = (stage: Stage, pluginDir: string): string | undefined =>
  (stage.action === 'skill' && !hasSkill(pluginDir, stage.skill ?? '') ? `skill hive:${stage.skill ?? ''} is not in this workspace's Hive plugin` : undefined);

type StageLaunch = { agent: AgentId; picked: Pick<AgentRun, 'model' | 'extraArgs' | 'specializedAgent'> };

// What a stage run launches (#290): the worker's agent, which a manual start may have picked, else the stage's; the stage's specialized agent
// (#710) under the picks' specialized agent and args, after the config's (launchRun), and the model runModel resolves. Or why it cannot start: an
// agent the config disables (#482), a skill (#710), an agent its machine lacks or a distro's claude logged out (#946, after the stat that
// waits for a distro's helper), or a specialized agent (#257) the plugin no longer has
async function stageLaunch({ worker, stage }: SpawnEffect, config: Runtime['config'], pluginDir: string, place: RunPlace): Promise<StageLaunch | { refusal: string }> {
  const agent = worker.agent ?? agentOf(stage, config);
  const refusal = disabledRefusal(agent, config.agentEnabled) ?? skillRefusal(stage, pluginDir) ?? (await runRefusal(agent, place));
  if (refusal !== undefined) return { refusal };
  const launch = stageRunLaunch(stage, worker.launch); // #710: a manual pick wins
  const picked = launchRun(launch, config.agentArgs[agent], () => specializedAgents(pluginDir)); // #316: the agents its workspace's folder delivers
  if ('refusal' in picked) return picked;
  return { agent, picked: { ...picked, model: runModel(picked.model, stage, agent, config) } };
}

export function createRunSpawner(deps: SpawnerDeps): RunSpawner {
  const { pool, log, dispatch, exitOf, fail, isLive, ptys, consoleStore, home, facts, plugin, externalMcp, machineFor, runAccounts } = deps;
  const setups = new Map<string, AbortController>(); // the worktree setups in flight, by run (#351): what a Stop's kill aborts
  // What the pool answers for any run: the exit frees it, a kill / focus failure reaches the bar, a start that never happened frees it too.
  const handlers = (ptyId: string, slug: string) => ({
    onExit: (): void => void exitOf(ptyId).then(dispatch),
    onError: (message: string): void => void fail(`worker ${slug}`, new Error(message)),
    onSpawnFailed: (message: string): void => void dispatch({ type: 'spawnFailed', ptyId, message }),
  });
  // #159: the machine launches after writing its files; a spawn resolves once the pty exists, as when it wrote them itself. A rejection is onSpawnFailed's
  const launched = (ptyId: string): Promise<void> => pool.started(ptyId).catch(() => undefined);
  // #953: the run's env: the seam resolved before anything starts, its accounts kept under the pty, the workspace's env over the account's
  const accountEnvOf = (ptyId: string, agent: AgentId | undefined, workspace: Workspace, env: Record<string, string>): Promise<Record<string, string>> => ptyAccountEnv(deps, ptyId, agent, workspace, env);
  // A start that fails before its pty (#945): spawnFailed frees the worker with the reason; undefined, for the caller to return on
  const failed = async (ptyId: string, err: unknown): Promise<undefined> => {
    await dispatch({ type: 'spawnFailed', ptyId, message: err instanceof AccountError ? refusalLine(err) : errorMessage(err) });
    return undefined;
  };

  // #317: the workspace's plugin folder, then the stage's launch on the activity's machine (#946): a refusal leaves nothing behind
  async function placedLaunch(effect: SpawnEffect, config: Runtime['config'], placed: Workspace): Promise<StageLaunch | { refusal: string }> {
    const folder = await pluginFolder(plugin, placed.name);
    if ('refusal' in folder) return folder;
    return stageLaunch(effect, config, folder.pluginDir, { machine: machineFor(effect.activity), folder: placed.path, ...agentCheck(config, deps.language()) });
  }

  // Where a stage starts (#283): HEAD in the worktree, kept as the stage-start ref and on the activity, which is what Restart resets to. One
  // per stage (#812): a start the stage already has (a free session's, an earlier run's, a feedback or handoff turn's) stays, so Restart undoes
  // all the stage did. A failure only costs the stage its Restart: logged, never a failed run.
  async function recordStart(runtime: Runtime, activity: Activity, task: Task, stage: string): Promise<void> {
    if (activity.stageStart?.stage === stage) return;
    const workspace = taskWorkspace(runtime.config, task);
    if (!workspace) return;
    try {
      const machine = machineFor(activity);
      const commit = await recordStageStart(machine, workspace.path, taskDir(machine.paths, workspace.path, activity), workSlug(activity, task));
      if (commit) await dispatch({ type: 'stageStarted', activityId: activity.id, stage, commit });
    } catch (err) {
      log.error(`stage start #${task.item.id}: ${errorMessage(err)}`);
    }
  }

  // The run's cwd (#299, #351, #444): the worktree made (or adopted) through runTaskSetup, which marks the task before its git when the
  // worktree still needs its setup, runs that git and the setup in one console run, and hands the setup a controller a Stop's kill reaches. A local task
  // switches the workspace's own checkout instead, already set up by its user: no setup. ensure* refreshes the base first (#119) and answers
  // with the `base: …` line; the nested repos' worktrees (#653) come right after, in the same run, once the run has ended the worktree and
  // branch rows (#450).
  async function prepare(runtime: Runtime, activity: Activity, task: Task, ptyId: string): Promise<string> {
    const { config } = runtime;
    const workspace = requireWorkspace(config, task); // the task's workspace, frozen by the reducer (#179); gone = spawnFailed with the reason
    const branch = taskBranch(activity, branchFor(config, task.item)); // a Restart's -r<n> (#283)
    const base = { ...workspaceBase(config, workspace), gitlabHosts: config.gitlabHosts }; // #854: the base remote, the workspace's base branch over the general one, its fork; #1045: the fork sync's GitLab hosts
    let reused: string | undefined; // #267: the branch ensure reused, which a failed setup names
    const machine = machineFor(activity);
    const ensure = async (on: Machine, run?: PrepareHooks): Promise<string> => {
      const prepared = activity.local
        ? await ensureCheckout(on, workspace.path, branch, base, activity.base?.ref, workspace.nestedRepos)
        : await ensureWorktree(on, workspace.path, workSlug(activity, task), branch, base, activity.base?.ref);
      run?.prepared(); // #450: the outer git alone is the worktree and branch rows' time; a local task's ensure runs with no run
      reused = prepared.reused;
      if (prepared.line) log.info(prepared.line);
      if (prepared.sync) await dispatch({ type: 'forkSynced', activityId: activity.id, sync: prepared.sync }); // #854
      for (const line of await prepareNested(on, workspace, prepared, branch, activity.local === true, base.remote, run?.nested)) log.info(line); // #653, #450: before the setup, in its console run, each repo its row
      return prepared.path;
    };
    if (activity.local) return ensure(machine);
    const controller = new AbortController();
    setups.set(ptyId, controller);
    try {
      return await runTaskSetup(machine, { log, dispatch, ptys, consoleStore, facts }, task, activity.id, workspace, taskDir(machine.paths, workspace.path, activity), ensure, { branch, base: shownBase(activity.base?.ref, base), signal: controller.signal }); // #390: the branch row's
    } catch (err) {
      throw controller.signal.aborted ? err : withReused(err, reused); // a Stop is no failure the branch could explain
    } finally {
      setups.delete(ptyId);
    }
  }

  // The Hive owns the worktree: created (or adopted) before the worker exists, so the runner only needs a cwd (prepare). A git refusal or a
  // failed setup takes the same path a spawner failure takes: the worker frees and the task keeps the reason until a manual start.
  async function spawn(runtime: Runtime, effect: SpawnEffect, size?: TerminalSize): Promise<void> {
    const { worker: { runId: ptyId }, activity, task, stage, session } = effect;
    if (!ptyId) return;
    const slug = workSlug(activity, task);
    const { config } = runtime;
    const placed = taskWorkspace(config, task); // #317: a task whose workspace left the config never starts: it has no folder to load
    const launch = placed ? await placedLaunch(effect, config, placed) : { refusal: noWorkspaceReason(task) }; // #516, #290, #946: before prepare, so a run that cannot start leaves no worktree, setup or prompt behind
    if ('refusal' in launch) {
      await dispatch({ type: 'spawnFailed', ptyId, message: launch.refusal });
      return;
    }
    const { agent } = launch; // the agent the reducer recorded on the worker (#925), a manual start's pick included (#290)
    const machine = machineFor(activity);
    let cwd: string;
    let env: Record<string, string>;
    let workspace: string;
    let external: readonly RunMcpServer[];
    let protocol: string;
    const protocolPath = taskProtocol(home, runtime, task).stage; // spawn, Continue and feedback alike: the session ends the stage itself (#167); its workspace's memory under it (#797)
    try {
      const resolved = requireWorkspace(config, task);
      workspace = resolved.name;
      external = await externalMcp(config, resolved.name); // #333
      env = await accountEnvOf(ptyId, agent, resolved, await runEnv(machine, resolved)); // #738, #854, #953: before prepare, so a refused account leaves no worktree; one a save removed fails the same way
      cwd = await prepare(runtime, activity, task, ptyId);
      protocol = await readProtocolText(protocolPath); // #927: Codex takes the protocol as text; an unreadable file fails the run here, never a run left with no pty
    } catch (err) {
      await dispatch({ type: 'spawnFailed', ptyId, message: err instanceof AccountError ? refusalLine(err) : errorMessage(err) });
      return;
    }
    // A Stop during the setup aborted it (abortSetup) and its exit freed the worker; one that landed right after the setup freed it too: no worker then.
    if (!isLive(ptyId)) { runAccounts.drop(ptyId); return; } // a Stop before the seam set its entry left nothing else to drop it
    if (effect.run === 'stage') await recordStart(runtime, activity, task, stage.name); // before the worker exists: nothing it commits can land first
    await plugin.ready(); // #316: again after the setup's awaits, so a render queued meanwhile is swapped in before the machine reads the folder
    // picked: runModel's model, the config's args (#924) then the picks' (#290)
    const run: RunInputs = { withHive: true, external, ...launch.picked, session: runSession(activity.sessionId, session) };
    // #159: the machine writes the prompt, the MCP config, the protocol and the run's own files, then renders the argv over its own paths and
    // the plugin folders it resolves from the workspace's name (#947)
    pool.start({ ptyId, machine, spec: { ptyId, slug, workspace, cwd, env, ...sized(size), prompt: { text: runPrompt(effect), name: slug }, protocol, agent: { id: agent, run } }, ...handlers(ptyId, slug) });
    await launched(ptyId);
    deps.startup?.({ ptyId, agent, cwd, machine }); // #1083: once the pty exists, so the subscribe replays everything it printed
  }

  // The user's own agent session (#164, #283), a task's or a workspace's local one (#587). Its cwd exists (the reducer checked it), so no
  // worktree step. Every run has the Hive's MCP; a local one is offered no task tool and is told the local protocol (#256). A copy's first run
  // (#587) forks the source, and its notice is the first prompt, or the run's instructions for Copilot (#875); the open route's prompt (#758)
  // is a first prompt too. Either goes in a file of its own: the task's <slug>.md is its stage prompt.
  async function spawnSession(runtime: Runtime, effect: SessionEffect, size?: TerminalSize): Promise<void> {
    const { worker: { runId: ptyId }, task, sessionId, continues, copy, prompt } = effect;
    if (!ptyId) return;
    const { config } = runtime;
    const place = await sessionRun(config, effect, plugin, machineFor(effect.activity).paths); // #317: its folder too, before anything is recorded
    if ('refusal' in place) {
      await dispatch({ type: 'spawnFailed', ptyId, message: place.refusal });
      return;
    }
    // #925: the worker carries its agent: a copy its source's, a resume its session's, a new session the one the route asked for
    const agent = ranAgent(effect.worker);
    const refused = disabledRefusal(agent, config.agentEnabled); // #482: no menu offers it; an API caller's session is refused before its pty
    const picked = refused !== undefined ? { refusal: refused } : launchRun(copy ? undefined : effect.worker.launch, config.agentArgs[agent], () => specializedAgents(place.pluginDir)); // #257: a copy never runs with its source's picks
    if ('refusal' in picked) {
      await dispatch({ type: 'spawnFailed', ptyId, message: picked.refusal });
      return;
    }
    const machine = machineFor(effect.activity);
    const onMachine = await runRefusal(agent, { machine, folder: place.workspace.path, ...agentCheck(config, deps.language()) }); // #946: the session gains the stage's check, before the stage start is recorded
    if (onMachine !== undefined) return void (await failed(ptyId, new Error(onMachine)));
    // #854, #953: before the stage start is recorded, as every refusal above; a refused account or a gone env frees the worker through spawnFailed
    const env = await accountEnvOf(ptyId, agent, place.workspace, await runEnv(machine, place.workspace)).catch((err: unknown) => failed(ptyId, err));
    if (env === undefined) return;
    // Refused above, before the stage start is recorded: a session that never runs leaves no mark
    // #812: a free session on a task records the stage start when the stage has none, before the agent runs, so Restart can undo its work. A
    // repo session runs in the main repo, and a checkout task in the user's own checkout, which Restart never resets (#444): nothing to record
    if (task !== undefined && inFlow(task) && !effect.activity.local && !(continues && effect.repo === true)) await recordStart(runtime, effect.activity, task, task.stage);
    const external = await externalMcp(config, place.workspace.name); // #333; #256: a local session has the Hive's tools too
    const [first, notice] = runners[agent].copyNotice === 'prompt' ? [copy?.notice ?? prompt, undefined] : [prompt, copy?.notice]; // #875: Copilot's one -i holds /fork
    // #797: a task's session reads its workspace's session protocol; #256: a local one its workspace's local protocol
    const protocolPath = task === undefined ? workspaceProtocolPaths(home, place.workspace.name).local : taskProtocol(home, runtime, task).session;
    // An unreadable protocol leaves no run to exit: spawnFailed frees the worker; a write or a copy the machine refuses rejects started, which does the same (#587)
    const protocol = await readProtocolText(protocolPath).catch((err: unknown) => failed(ptyId, err));
    if (protocol === undefined) return;
    await plugin.ready(); // #316: as spawn's, after the last await
    const model = picked.model ?? defaultModel(config, agent); // #482: a session, a copy included, runs the default when it picked none
    const run: RunInputs = { withHive: true, external, ...picked, ...(model === undefined ? {} : { model }), session: runSession(sessionId, continues ? 'continue' : 'new'), ...(notice === undefined ? {} : { notice }) };
    const copied = copy === undefined ? {} : { copy: { from: copy.from, ...(copy.name === undefined ? {} : { name: copy.name }) } };
    pool.start({
      ptyId, machine,
      spec: { ptyId, slug: place.slug, workspace: place.workspace.name, cwd: place.cwd, env, ...sized(size), ...(first === undefined ? {} : { prompt: { text: first, name: ptyId } }), protocol, agent: { id: agent, run, ...copied } },
      ...handlers(ptyId, place.slug),
    });
    await launched(ptyId);
  }

  // A plain terminal's launch (#696): where it wakes (the cwd it held while on disk, else its start dir) and its ring: written to its log as
  // it ends, the old one replayed first after a sleep. The log stays on the host, whose PtyHost writes it. Its env is the workspace's (#738):
  // keep tells the machine to add its own HISTFILE and the shims first on PATH from its own disk (#947)
  async function keptLaunch(machine: Machine, terminal: Terminal, startDir: string, env: Record<string, string>): Promise<Pick<RunSpec, 'cwd' | 'env' | 'keep'>> {
    await ensureTerminalsDir(home);
    const [cwd, seed] = await Promise.all([wakeDir(machine, terminal.cwd, startDir), readScrollback(home, terminal.terminalId)]);
    const log = scrollbackPath(home, terminal.terminalId);
    return { cwd, env, keep: seed === undefined ? { log } : { log, seed } };
  }

  // A terminal (#283): the pool runs it in a pty (#251) like any run, with no agent, no MCP and no prompt. A run command (#300) is looked up
  // by name only now, and its output to the console (#353): a click the config changed since fails in the bar instead of running something
  // else. No task: a workspace's shell (#292). Its env is the workspace's (#348, #738); a command's own is exported over it. A plain one is kept (#696).
  async function spawnTerminal(runtime: Runtime, { terminal, activity, task }: Extract<Effect, { type: 'spawnTerminal' }>, size?: TerminalSize): Promise<void> {
    if (activity.kind === 'local' || !task) return spawnLocalTerminal(runtime, terminal, size);
    const { terminalId: ptyId } = terminal;
    const { config } = runtime;
    const workspace = taskWorkspace(config, task);
    if (!workspace) {
      await dispatch({ type: 'spawnFailed', ptyId, message: noWorkspaceReason(task) });
      return;
    }
    // a command not enabled here (a save raced the click) fails in the bar (#511)
    const found = terminal.command === undefined ? undefined : commandIn(config.comb.commands, workspace.name, terminal.command);
    if (terminal.command !== undefined && !found) {
      await dispatch({ type: 'spawnFailed', ptyId, message: `comando "${terminal.command}" não está habilitado no workspace ${workspace.name}` });
      return;
    }
    const machine = machineFor(activity);
    const startDir = taskDir(machine.paths, workspace.path, activity);
    const env = await accountEnvOf(ptyId, undefined, workspace, await runEnv(machine, workspace)); // #854, #953: a fork's GH_REPO, resolved once per launch; a rejection is server.ts' spawnFailed
    const where = found ? { cwd: startDir, env } : await keptLaunch(machine, terminal, startDir, env); // a command's run is never kept (#696)
    pool.start({
      ptyId, machine,
      spec: { ptyId, slug: workSlug(activity, task), workspace: workspace.name, terminal: true, ...where, ...sized(size), ...(found ? { run: { command: found.command, env: found.env } } : {}) },
      ...handlers(ptyId, workSlug(activity, task)),
    });
    await launched(ptyId);
    // A run command's output goes to its console channel (#353); its timeout (#511) stops it the way its Stop does, through the reducer's kill
    if (found) feedConsole({ ptys, consoleStore }, commandChannel(workspace.name, found.name), ptyId, { label: `#${task.item.id}`, timeout: found.timeout, onTimeout: () => void dispatch({ type: 'stop', ptyId }) });
  }

  // A local activity's terminal (#292): the user's shell in the workspace's main checkout, on whatever branch is checked out there, with no
  // task, no worktree, no checkout and no setup. A name a save removed since the click fails in the bar, as a gone run command does.
  async function spawnLocalTerminal(runtime: Runtime, terminal: Terminal, size?: TerminalSize): Promise<void> {
    const { terminalId: ptyId } = terminal;
    const name = localWorkspaceOf(terminal.activityId) ?? '';
    const workspace = workspaceByName(runtime.config, name);
    if (!workspace) {
      await dispatch({ type: 'spawnFailed', ptyId, message: `workspace "${name}" não existe mais` });
      return;
    }
    const machine = machineFor(workspace); // #932: the workspace's own machine; its shell has no task's activity
    const env = await accountEnvOf(ptyId, undefined, workspace, await runEnv(machine, workspace)); // #953
    pool.start({
      ptyId, machine,
      spec: { ptyId, slug: LOCAL_SLUG, workspace: workspace.name, terminal: true, ...sized(size), ...(await keptLaunch(machine, terminal, workspace.path, env)) },
      ...handlers(ptyId, LOCAL_SLUG),
    });
    await launched(ptyId);
  }

  const abortSetup = (ptyId: string): void => setups.get(ptyId)?.abort();

  return { spawn, spawnSession, spawnTerminal, recordStart, abortSetup, prepare };
}
