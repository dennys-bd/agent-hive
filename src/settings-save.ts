import { activityOfWorker, taskOfWorker } from './activities.js';
import { migrateTransitions } from './config-migrate.js';
import { flatten, flowOf } from './flows.js';
import { destinationOf } from './stage-delete.js';
import { DEFAULT_CONFIG, taskWorkspace, loadConfigIfPresent, parseConfig } from './config.js';
import type { Refusal } from './server-tasks.js';
import { HIVE_SOURCE, inFlow } from './tasks.js';
import { parseSetup } from './setup-script.js';
import { nestedProblemText, nestedRepoProblem } from './nested-check.js';
import { CLEAN_EXPERIMENT_DEFAULTS, type CombConfig, type Config, type Flow, type FlowEnd, type Language, type Workspace, type SettingsBody, type SourceConfig, type Stage, type State, type UsageRule } from './types.js';
import type { MachineFor } from './machine.js';
import { machineRefusal, waitRefusal } from './machines.js';
import { workspacePathProblem } from './worktree.js';
import { gitlabForkLine, isGitlabFork } from './fork.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;

export const isNameMap = (raw: unknown): raw is Record<string, string> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw) && Object.values(raw).every((v) => typeof v === 'string');

// #846: a source rename carries createIn, as the form carries the stages' from by row id; a body that names createIn wins
const renamedCreateIn = (createIn: string | undefined, renames: unknown): string | undefined =>
  (createIn !== undefined && isNameMap(renames) && Object.hasOwn(renames, createIn) ? renames[createIn] : createIn);

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// #1393: an omitted end keeps the saved one, its entries under their sources' new names; a source the body no longer lists takes its entry along
function savedEnd(end: FlowEnd | undefined, renames: unknown, sources: unknown): FlowEnd | undefined {
  if (end === undefined) return undefined;
  const names = isNameMap(renames) ? renames : {};
  const kept = Array.isArray(sources) ? new Set<unknown>([HIVE_SOURCE, ...sources.map((s: unknown) => (isRecord(s) ? s.name : undefined))]) : undefined;
  const entries = Object.entries(end.sources).map(([name, list]) => [Object.hasOwn(names, name) ? names[name] : name, list] as const);
  return { ...end, sources: Object.fromEntries(entries.filter(([name]) => kept === undefined || kept.has(name))) };
}

// #134 per flow (#565): a flow sent without transitions gets them from its stages, and onFinish leaves them; a value that is not a list of flows is the parser's to name
const migratedFlows = (flows: unknown): unknown =>
  (Array.isArray(flows) ? flows.map((f: unknown) => (isRecord(f) ? { ...f, ...(migrateTransitions({ comb: { stages: f.stages, transitions: f.transitions } }) as { comb: object }).comb } : f)) : flows);

// #621, decision 11a: only the variable routes write a workspace's variables and only the copy's its copyDocuments (#1262), so a save takes each one's from the saved file by name,
// whatever the body holds, and a workspace the file does not have starts with none. A body that is not a list is the parser's to name
function savedVariables(workspaces: unknown, current: Config | undefined): unknown {
  if (!Array.isArray(workspaces)) return workspaces;
  return workspaces.map((w: unknown) => {
    if (!isRecord(w)) return w;
    const saved = current?.comb.workspaces.find((s) => s.name === w.name);
    return { ...w, variables: saved?.variables ?? {}, copyDocuments: saved?.copyDocuments ?? false };
  });
}

/** The body over the saved file: a key the body omits keeps the saved value (the form always sends the ones it owns). A file that does
 * not parse (one from before the Comb, or from before workspace names) is no current config: the body is all there is. */
export async function configFrom(home: string, body: Partial<SettingsBody>): Promise<Config> {
  const current = await loadConfigIfPresent(home).catch(() => undefined);
  const saved = flatten(current?.comb.flows ?? []);
  // #861: the stage renames, checked against the saved and the sent stages (#565: every sent flow's); what the saved file names by a stage follows them
  const stageRenames = stageRenamesOf(body.stageRenames, saved.stages, Array.isArray(body.flows) ? flatten(body.flows).stages : saved.stages);
  const config = parseConfig({
    comb: {
      prefix: body.prefix,
      workspaces: body.workspaces === undefined ? current?.comb.workspaces : savedVariables(body.workspaces, current), // the form's workspaces list (#179), each with its saved variables (#621)
      sources: body.sources ?? renamedSwitchAt(current?.comb.sources, stageRenames), // the form's sources list (#180); [] = no source
      flows: body.flows === undefined ? current?.comb.flows : migratedFlows(body.flows), // #565: the form always sends it; an API caller that omits it keeps the saved flows
      commands: body.commands ?? current?.comb.commands, // the form always sends it (#511), [] included
      hiveSource: body.hiveSource ?? current?.comb.hiveSource, // #846
      createIn: body.createIn ?? renamedCreateIn(current?.comb.createIn, body.renames),
      end: body.end ?? savedEnd(current?.comb.end, body.renames, body.sources), // #1393
    },
    commandSemaphores: body.commandSemaphores ?? current?.commandSemaphores, // #796: the form always sends it, [] included; an API caller that omits it keeps the saved list
    auth: body.auth ?? current?.auth, // the form sends it with a GitHub source; an API caller that omits it keeps the saved transport
    agentModels: body.agentModels ?? current?.agentModels ?? DEFAULT_CONFIG.agentModels, // #482: the form always sends it; an API caller that omits it keeps the saved one
    agentEnabled: body.agentEnabled ?? current?.agentEnabled ?? DEFAULT_CONFIG.agentEnabled, // #482: the same
    claudePlanSidebar: body.claudePlanSidebar ?? current?.claudePlanSidebar ?? DEFAULT_CONFIG.claudePlanSidebar, // #1261: the same
    keepDeletedOut: body.keepDeletedOut ?? current?.keepDeletedOut ?? DEFAULT_CONFIG.keepDeletedOut, // #1392: the same
    linuxStallLimit: body.linuxStallLimit ?? current?.linuxStallLimit ?? DEFAULT_CONFIG.linuxStallLimit, // #976: the same
    agentTiers: body.agentTiers ?? current?.agentTiers ?? DEFAULT_CONFIG.agentTiers, // #1129: the same rule as agentModels
    agentArgs: body.agentArgs ?? current?.agentArgs ?? DEFAULT_CONFIG.agentArgs, // the form always sends it (#924); an API caller that omits it keeps the saved lists
    branch: body.branch ?? current?.branch, // the form always sends it (empty field = key absent); an API caller that omits it keeps the current template
    logLevel: body.logLevel ?? current?.logLevel, // the form always sends it; an API caller that omits it keeps the saved one
    budget: body.budget ?? current?.budget,
    usageRules: body.usageRules ?? renamedRules(current?.usageRules, stageRenames),
    language: body.language ?? current?.language, // the form always sends it; an API caller that omits it keeps the saved one
    theme: body.theme ?? current?.theme, // the form always sends it (#296); an API caller that omits it keeps the saved one
    terminalFont: body.terminalFont ?? current?.terminalFont, // the form always sends it (#376), "" included; an API caller that omits it keeps the saved one
    trustedDomains: body.trustedDomains ?? current?.trustedDomains, // the form always sends it (#404), [] included; POST /trusted-domains sends the list plus its host
    variables: current?.variables ?? {}, // #1173: never from the body; only the plugins view's route writes the global values, so a stale Settings draft cannot overwrite one
    variableDefinitions: current?.variableDefinitions ?? {}, // #1262: never from the body, as the values above: only the variable routes write it
    gitlabHosts: body.gitlabHosts ?? current?.gitlabHosts, // the form always sends it (#1044), [] included; POST /trusted-domains sends none and keeps the saved list
    shortcuts: body.shortcuts ?? current?.shortcuts, // the form always sends it (#449), {} included; POST /trusted-domains sends none and keeps the saved map
    consoleLines: body.consoleLines ?? current?.consoleLines, // the form always sends it (#353); an API caller that omits it keeps the saved value
    baseBranch: body.baseBranch ?? current?.baseBranch, // the form always sends it ('' = automatic); an omitted key keeps the saved one
    onClose: body.onClose ?? current?.onClose, // the form always sends it (#513); an API caller that omits it keeps the saved value
    notifications: body.notifications ?? current?.notifications, // the form always sends it (#199); an API caller that omits it keeps the saved value
    checkUpdates: body.checkUpdates ?? current?.checkUpdates, // the form always sends it (#1165); an API caller that omits it keeps the saved value
    cleanExperiment: body.cleanExperiment ?? current?.cleanExperiment ?? CLEAN_EXPERIMENT_DEFAULTS, // #1110: the form always sends it; an API caller that omits it keeps the saved scope, and a first save writes the defaults
    deleteActivity: body.deleteActivity ?? current?.deleteActivity, // the form always sends it (#236, #573); an API caller that omits it keeps the saved scope
    shutdownIdleMinutes: body.shutdownIdleMinutes ?? current?.shutdownIdleMinutes, // the form always sends it (#233); an API caller that omits it keeps the saved value
    approvalMinutes: body.approvalMinutes ?? current?.approvalMinutes, // the form always sends it (#268); an API caller that omits it keeps the saved value
    rateLimitWaitMinutes: body.rateLimitWaitMinutes ?? current?.rateLimitWaitMinutes, // the form always sends it (#805); an API caller that omits it keeps the saved value
    showGithubQuota: body.showGithubQuota ?? current?.showGithubQuota, // the form always sends it; an API caller that omits it keeps the saved value
    closeSessionTab: body.closeSessionTab ?? current?.closeSessionTab, // the form always sends it (#614); an API caller that omits it keeps the saved value
    closeStageTab: body.closeStageTab ?? current?.closeStageTab, // same rules (#614)
    closeSessionTabNotice: body.closeSessionTabNotice ?? current?.closeSessionTabNotice, // same rules; the notice's checkbox sends it alone (#614)
    closeStageTabNotice: body.closeStageTabNotice ?? current?.closeStageTabNotice, // same rules (#614)
    sleepNotice: body.sleepNotice ?? current?.sleepNotice, // the form always sends it (#672); a notice's checkbox sends it alone
    sleepAutoNotice: body.sleepAutoNotice ?? current?.sleepAutoNotice, // same rules (#672)
    sleepIdleNotice: body.sleepIdleNotice ?? current?.sleepIdleNotice, // same rules (#672)
    sleepAllNotice: body.sleepAllNotice ?? current?.sleepAllNotice, // same rules (#672)
    closeTerminalTab: body.closeTerminalTab ?? current?.closeTerminalTab, // the form always sends it (#696)
    closeTerminalTabNotice: body.closeTerminalTabNotice ?? current?.closeTerminalTabNotice, // same rules; the keep notice's checkbox sends it alone (#696)
    defaultAgent: body.defaultAgent ?? current?.defaultAgent, // the form always sends it (#516); an API caller that omits it keeps the saved one
    fileIcons: body.fileIcons ?? current?.fileIcons, // the form always sends it (#754); an API caller that omits it keeps the saved one
    sidebarsPerView: body.sidebarsPerView ?? current?.sidebarsPerView, // the form always sends it (#821); an API caller that omits it keeps the saved one
    signals: body.signals ?? current?.signals, // the form always sends it (#727); an API caller that omits it keeps the saved one
    editor: body.editor ?? current?.editor, // the form always sends it (#780); an API caller that omits it keeps the saved one
    mcp: body.mcp ?? current?.mcp ?? DEFAULT_CONFIG.mcp, // #333: the form never sends it, the MCP routes do; a first save, or a file from before the key, writes the defaults
    reviewer: body.reviewer ?? current?.reviewer, // the form never sends it (#328); the reviewer menu (4.3) may; an omitted key keeps the saved one
    accounts: body.accounts ?? current?.accounts ?? {}, // #952: the form always sends it (#964); an API caller that omits it (memory cap, trusted domains) keeps the saved selection, and a first save writes {}
  });
  stageMovesOf(body.stageMoves, stageRenames, current?.comb.flows ?? [], config.comb.flows); // #368: throws its refusal; the parsed flows, so a malformed list is the parser's to name
  return config;
}

// The names of the workspaces an occupied worker's task resolves to: a stage run, or a free session, is inside one of their worktrees.
// A local session's worker (#587) names its workspace itself: it runs in that checkout.
function busyWorkspaces(config: Config, state: State): Set<string> {
  return new Set(state.workers.flatMap((s) => {
    if (s.status === 'empty') return [];
    const local = activityOfWorker(state, s);
    if (local?.kind === 'local') return [local.workspace];
    const task = taskOfWorker(state, s);
    const workspace = task && taskWorkspace(config, task);
    return workspace ? [workspace.name] : [];
  }));
}

// #932: a workspace the other config holds too, on either side of a save: the same name, path and machine
const isUnchanged = (workspace: Workspace, other: Pick<Config, 'comb'> | undefined): boolean =>
  other?.comb.workspaces.some((w) => w.name === workspace.name && w.path === workspace.path && w.machine === workspace.machine) === true;

/** The workspaces whose folder the save can check (#932): one on an unavailable machine is the 409 when the save adds or changes it, and is left
 *  unchecked when the save keeps it as it was, so a stopped distro never blocks a save of anything else. */
async function reachable(workspaces: readonly Workspace[], machineFor: MachineFor, live: Pick<Config, 'comb'> | undefined): Promise<Workspace[] | Refusal> {
  const kept: Workspace[] = [];
  for (const workspace of workspaces) {
    const isKept = isUnchanged(workspace, live);
    // #1314: what the save adds or changes waits for the distro's Node; a workspace it leaves alone never holds it
    const refusal = await (isKept ? machineRefusal : waitRefusal)(machineFor(workspace), workspace.path);
    if (refusal === undefined) kept.push(workspace);
    else if (!isKept) return refusal;
  }
  return kept;
}

// Two workspaces that resolve to the same folder (a trailing slash, a symlink and its target): the pair, name first, first found wins.
// Run only once every path is a confirmed git top level, so realpath never sees a bad one. #932: each folder on its own machine, and only a
// pair on one machine compares: a distro's /home/u/r is not the host's
async function sameFolderPair(workspaces: Workspace[], machineFor: MachineFor): Promise<[Workspace, Workspace] | undefined> {
  const real = await Promise.all(workspaces.map((p) => machineFor(p).fs.realpath(p.path)));
  for (let i = 0; i < workspaces.length; i += 1) {
    for (let j = i + 1; j < workspaces.length; j += 1) {
      if (workspaces[i].machine === workspaces[j].machine && real[i] === real[j]) return [workspaces[i], workspaces[j]];
    }
  }
  return undefined;
}

/** Why a save cannot take `next`'s workspaces (#179, #202): every folder must be a repo's top level on its machine (400, #932), two workspaces
 * may not resolve to the same folder (400: a live task's worktree in one would show as an orphan, removable, under the other), and a workspace a
 * running task resolves to cannot be removed, re-pathed or put on another machine (409): its worker stays in the old repo. A new or changed workspace on an unavailable
 * machine is that machine's 409 (#932). Any other workspace may come and go. */
export async function workspacesRefusal(next: Config, machineFor: MachineFor, live?: { config: Config; state: State }): Promise<Refusal | undefined> {
  const reached = await reachable(next.comb.workspaces, machineFor, live?.config);
  if (!Array.isArray(reached)) return reached;
  for (const workspace of reached) {
    const problem = await workspacePathProblem(machineFor(workspace), workspace.path);
    if (problem) return { status: HTTP_BAD_REQUEST, message: problem };
  }
  const same = await sameFolderPair(reached, machineFor);
  if (same) return { status: HTTP_BAD_REQUEST, message: `workspaces ${same[0].name} and ${same[1].name} point at the same folder` };
  if (!live) return undefined;
  const busy = busyWorkspaces(live.config, live.state);
  const lost = live.config.comb.workspaces.find((p) => busy.has(p.name) && !isUnchanged(p, next));
  return lost ? { status: HTTP_CONFLICT, message: `workspace ${lost.name} has a running worker` } : undefined;
}

/** Why a save cannot take a workspace's nested repos (#653): the first path git says cannot be one, named after its workspace, with the cause
 * and its fix (400). The parser already checked each path's shape, and workspacesRefusal each folder. #932: on the workspace's machine; an
 * unchanged workspace on an unavailable machine is skipped, a new or changed one is the 409. */
export async function nestedRefusal(next: { comb: Pick<CombConfig, 'workspaces'> }, machineFor: MachineFor, live?: Pick<Config, 'comb'>): Promise<Refusal | undefined> {
  const reached = await reachable(next.comb.workspaces, machineFor, live);
  if (!Array.isArray(reached)) return reached;
  for (const workspace of reached) {
    const machine = machineFor(workspace);
    for (const path of workspace.nestedRepos) {
      const problem = await nestedRepoProblem(machine, workspace.path, path);
      if (problem) return { status: HTTP_BAD_REQUEST, message: `${workspace.name}: nested repo ${path}: ${nestedProblemText(path, problem)}` };
    }
  }
  return undefined;
}

/** Why a save cannot take a fork workspace (#1045, decision 14): one whose original's remote or origin is on a GitLab host of the saved
 * gitlabHosts (400), in the words its sync reports. After the folder checks, on each workspace's machine; a remote of no host kind is the
 * sync's NOT_GITHUB, never a refusal here. */
export async function forkRefusal(next: { comb: Pick<CombConfig, 'workspaces'> } & Pick<Config, 'gitlabHosts'>, machineFor: MachineFor, live?: Pick<Config, 'comb'>): Promise<Refusal | undefined> {
  const reached = await reachable(next.comb.workspaces, machineFor, live);
  if (!Array.isArray(reached)) return reached;
  for (const workspace of reached) {
    if (await isGitlabFork(machineFor(workspace), workspace, next.gitlabHosts)) return { status: HTTP_BAD_REQUEST, message: gitlabForkLine(workspace.name) };
  }
  return undefined;
}

// Each script with the prefix its 400 carries: the setup's text is unchanged since #299, the teardown's names itself (#654)
const SCRIPTS = [['setup', ''], ['teardown', 'teardown ']] as const;

/** Why a save cannot take a workspace's worktree scripts (#299, #654): the first line parseSetup refuses, named after its workspace and, for
 * the teardown, the script (400). A LOAD file is read only when the script runs, so its own lines are checked then. */
export function setupRefusal(next: Config, machineFor: MachineFor): Refusal | undefined {
  for (const workspace of next.comb.workspaces) {
    for (const [key, prefix] of SCRIPTS) {
      try {
        parseSetup(workspace[key] ?? '', { allowLoad: true, paths: machineFor(workspace).paths }); // #932: its machine's paths; paths never call the machine
      } catch (err) {
        return { status: HTTP_BAD_REQUEST, message: `${workspace.name}: ${prefix}${(err as Error).message}` };
      }
    }
  }
  return undefined;
}

const RENAMES_SHAPE = 'renames must map source names to source names';
const WORKSPACE_RENAMES_SHAPE = 'workspaceRenames must map workspace names to workspace names';

/** How a rename map's refusals name it: the body's key, what a key must be, and what a value must be. isReusable: whether a new row may take
 * a renamed one's old name: not a source's, whose tasks carry the name; a workspace's may (#1326). */
interface RenameWords { field: string; saved: string; noun: string; isReusable: boolean }
const SOURCE_WORDS: RenameWords = { field: 'renames', saved: 'source of the running Hive', noun: 'source', isReusable: false };
const WORKSPACE_WORDS: RenameWords = { field: 'workspaceRenames', saved: 'saved workspace', noun: 'workspace', isReusable: true };

// The map itself (#278, #1326), first problem wins: each key a saved name that, unless reusable, leaves the config or is itself a new
// name (a swap, a chain), each value a name of the sent config, no two keys onto one value.
function renamesProblem(renames: Record<string, string>, next: readonly string[], saved: readonly string[], words: RenameWords): string | undefined {
  const entries = Object.entries(renames);
  const targets = entries.map(([, to]) => to);
  const unknown = entries.find(([from]) => !saved.includes(from));
  if (unknown) return `${words.field}: ${unknown[0]} is not a ${words.saved}`;
  const kept = words.isReusable ? undefined : entries.find(([from]) => next.includes(from) && !targets.includes(from));
  if (kept) return `${words.field}: ${kept[0]} is still a ${words.noun} of this config`;
  const stray = entries.find(([, to]) => !next.includes(to));
  if (stray) return `${words.field}: ${stray[1]} is not a ${words.noun} of this config`;
  const at = targets.findIndex((to, i) => targets.indexOf(to) !== i);
  if (at < 0) return undefined;
  const [from, to] = entries[at];
  return `${words.field}: ${entries[targets.indexOf(to)][0]} and ${from} both rename to ${to}`;
}

const sourceNames = (config: Config): string[] => config.comb.sources.map((b) => b.name);

// The names of a body's workspaces, undefined when the list is malformed: the parser names that
const sentNames = (rows: unknown): string[] | undefined =>
  (Array.isArray(rows) && rows.every((w: unknown) => isRecord(w) && typeof w.name === 'string') ? rows.map((w: { name: string }) => w.name) : undefined);

/** Why a save cannot apply `workspaceRenames` (#1326, 400). sent: the body's raw workspaces, absent when it keeps the saved ones. saved: the
 * config file's names; with none there is nothing to rename. */
export function workspaceRenamesRefusal(renames: unknown, sent: unknown, saved: readonly string[] | undefined): Refusal | undefined {
  const next = sent === undefined ? saved : sentNames(sent);
  if (renames === undefined || saved === undefined || next === undefined) return undefined;
  if (!isNameMap(renames)) return { status: HTTP_BAD_REQUEST, message: WORKSPACE_RENAMES_SHAPE };
  const message = renamesProblem(renames, next, saved, WORKSPACE_WORDS);
  return message === undefined ? undefined : { status: HTTP_BAD_REQUEST, message };
}

/** Why a save cannot apply `renames` (#278): a map that is not source names or one the running Hive cannot apply (400), or a new name that a
 * task the rename does not rewrite still carries, a removed source's (409): the renamed source would inherit it. Nothing to carry without a
 * live Hive, and an omitted map renames nothing. */
export function renamesRefusal(renames: unknown, next: Config, live?: { config: Config; state: State }): Refusal | undefined {
  if (!live || renames === undefined) return undefined;
  if (!isNameMap(renames)) return { status: HTTP_BAD_REQUEST, message: RENAMES_SHAPE };
  const problem = renamesProblem(renames, sourceNames(next), sourceNames(live.config), SOURCE_WORDS);
  if (problem) return { status: HTTP_BAD_REQUEST, message: problem };
  const taken = Object.values(renames).find((to) => !Object.hasOwn(renames, to) && live.state.tasks.some((c) => c.item.source === to));
  if (taken === undefined) return undefined;
  const count = live.state.tasks.filter((c) => c.item.source === taken).length;
  return { status: HTTP_CONFLICT, message: `source ${taken} is still used by ${count} tasks of a removed source: close them first` };
}

// #846: the one refusal the form cannot make itself; only the server holds the state
const HIVE_BUSY: Record<Language, (n: number) => string> = {
  en: (n) => `${n} tasks are still in hive; close them before turning it off`,
  pt: (n) => `${n} tarefas ainda estão no hive; feche-as antes de desligá-lo`,
};

/** Why a save cannot turn hive off (#846): the live state still holds a task created in the Hive (409, in the save's language). A first setup
 * has no task. */
export function hiveSourceRefusal(next: Config, state: State | undefined, language: Language): Refusal | undefined {
  if (next.comb.hiveSource || state === undefined) return undefined;
  const n = state.tasks.filter((c) => c.created).length;
  return n === 0 ? undefined : { status: HTTP_CONFLICT, message: HIVE_BUSY[language](n) };
}

const STAGE_RENAMES_SHAPE = 'stageRenames must map stage names to stage names';

/** A stage rename map with the stages renamed to themselves dropped (#861); anything else renames nothing (configFrom already refused it). */
export const movedStages = (raw: unknown): Record<string, string> =>
  (isNameMap(raw) ? Object.fromEntries(Object.entries(raw).filter(([from, to]) => from !== to)) : {});

/** A save's stage renames (#861), checked: each key a stage of the saved config, each value a stage the save sends, no two onto one. Throws the
 * refusal's words, which saveSettings answers as a 400, as it does every configFrom failure. */
export function stageRenamesOf(raw: unknown, saved: readonly Stage[], next: readonly Stage[]): Record<string, string> {
  if (raw === undefined) return {};
  if (!isNameMap(raw)) throw new Error(STAGE_RENAMES_SHAPE);
  const moved = Object.entries(movedStages(raw));
  const unknown = moved.find(([from]) => !saved.some((s) => s.name === from));
  if (unknown) throw new Error(`Unknown stage to rename: "${unknown[0]}"`);
  const stray = moved.find(([, to]) => !next.some((s) => s.name === to));
  if (stray) throw new Error(`Renamed stage "${stray[1]}" is not in the new stages`);
  const twice = moved.find(([, to], i) => moved.findIndex(([, other]) => other === to) !== i);
  if (twice) throw new Error(`Two stages renamed to "${twice[1]}"`);
  return Object.fromEntries(moved);
}

const STAGE_MOVES_SHAPE = 'stageMoves must map stage names to stage names';

/** Where a save sends the tasks of the stages it removes (#368), checked after the renames: each key a saved stage that is neither renamed nor
 * kept, each value a stage the save sends, and the stages of one saved flow into one new flow. Throws the refusal's words (a 400). */
export function stageMovesOf(raw: unknown, renames: Record<string, string>, saved: readonly Flow[], next: readonly Flow[]): Record<string, string> {
  if (raw === undefined) return {};
  if (!isNameMap(raw)) throw new Error(STAGE_MOVES_SHAPE);
  const entries = Object.entries(raw);
  const unknown = entries.find(([from]) => flowOf(saved, from) === undefined);
  if (unknown) throw new Error(`Unknown stage to move: "${unknown[0]}"`);
  const renamed = entries.find(([from]) => Object.hasOwn(renames, from));
  if (renamed) throw new Error(`Stage "${renamed[0]}" is both renamed and moved`);
  const kept = entries.find(([from]) => flowOf(next, from) !== undefined);
  if (kept) throw new Error(`Stage "${kept[0]}" is moved, but this config still has a stage of that name`);
  const stray = entries.find(([, to]) => flowOf(next, to) === undefined);
  if (stray) throw new Error(`Stage "${stray[0]}" moves to "${stray[1]}", which is not in the new stages`);
  const split = saved.find((flow) => new Set(entries.filter(([from]) => flowOf(saved, from) === flow).map(([, to]) => flowOf(next, to))).size > 1);
  if (split) throw new Error(`The stages of flow "${split.name}" move to more than one flow`);
  return raw;
}

const renamedStage = (name: string, renames: Record<string, string>): string => (Object.hasOwn(renames, name) ? renames[name] : name);

/** The first flow a save strands tasks of (#565), and how many. */
export interface Stranded { flow: string; count: number }

/** The first flow whose tasks a save leaves with no destination (#565), and how many: each task's stage under the save's renames is gone, and
 * destinationOf finds no stage of its own flow, because the flow went or none of its stages survives, and the save chose none for it (#368). A task in no saved flow is setStages'. */
export function strandedTasks(state: Pick<State, 'tasks'>, saved: readonly Flow[], next: readonly Flow[], stageRenames: Record<string, string>, stageMoves: Record<string, string> = {}): Stranded | undefined {
  const old = saved.map((f) => ({ ...f, stages: f.stages.map((s) => ({ ...s, name: renamedStage(s.name, stageRenames) })) }));
  const kept = flatten(next).stages;
  const lost = state.tasks.flatMap((task) => {
    if (!inFlow(task)) return []; // #566: a task outside the flow is in no flow a save could strand
    const stage = renamedStage(task.stage, stageRenames);
    if (kept.some((s) => s.name === stage)) return [];
    const flow = flowOf(old, stage);
    return flow !== undefined && destinationOf(task, stage, old, next, stageMoves) === undefined ? [flow.name] : [];
  });
  const [first] = lost;
  return first === undefined ? undefined : { flow: first, count: lost.filter((f) => f === first).length };
}

/** The 409 text (#565): a deleted flow and one whose stages were all replaced read alike, since neither keeps a stage for its tasks. */
export const strandedMessage = (flow: string, count: number): string =>
  `Flow "${flow}" holds ${count} ${count === 1 ? 'task' : 'tasks'} and none of its stages survives this save: move them to another flow, or keep one of its stages`;

/** Why a save cannot drop a flow's tasks (#565): the live state holds a task strandedTasks finds (409). Without the check, a save by API or over
 * stale state would let setStages move them into another flow. A first setup has no task. */
export function strandedRefusal(next: Config, state: State | undefined, stageRenames: Record<string, string>, stageMoves: Record<string, string> = {}): Refusal | undefined {
  const lost = state && strandedTasks(state, state.flows, next.comb.flows, stageRenames, stageMoves);
  return lost && { status: HTTP_CONFLICT, message: strandedMessage(lost.flow, lost.count) };
}

/** The saved usage rules with each stage cap under its stage's new name (#861): what a body that omits usageRules keeps. The form sends its own,
 * already under the new names. */
export const renamedRules = (rules: UsageRule[] | undefined, renames: Record<string, string>): UsageRule[] | undefined =>
  rules?.map((r) => (r.stage === undefined ? r : { ...r, stage: renamedStage(r.stage, renames) }));

/** The saved sources with each switchAt under its stage's new name (#861): what a body that omits sources keeps. The form sends switchAt by its
 * stage draft, already under the new name. */
export const renamedSwitchAt = (sources: SourceConfig[] | undefined, renames: Record<string, string>): SourceConfig[] | undefined =>
  sources?.map((s) => ({ ...s, switchAt: renamedStage(s.switchAt, renames) }));
