// Every load-time migration a hive.config.json may need: #511 (each workspace's run commands and its setup timeout in minutes), #513 (the
// menuBar / stopOnClose pair), #515 (a stage's single onStart / onFinish action per source), #516 (the default agent), #924 (claudeArgs into agentArgs), #927 (agentArgs.codex), #873 (each agent record's copilot), #482 (each agent's default model and switch), #1129 (the tier table), #754 (the files tree's icons), #846 (where new tasks are created), #134 (comb.transitions from the stage list), #727 (retired keys) #564 (a flat comb as one main flow), #1173 (the global variables), #1261 (the plan sidebar switch) and #976 (the Linux pressure limit). readConfig reads a file through here, in memory only: the next save writes today's shape. Pure and
// idempotent; malformed entries pass through untouched, so parseConfig still names their fault.

import { MAIN_FLOW } from './flows.js';
import { agentPrompt, hasFixedVerdicts } from './stage-agent.js';
import { AGENT_IDS, END, FILE_ICONS_DEFAULTS, LINUX_STALL_LIMIT_DEFAULT, type SourceAction, type Stage, type Transition } from './types.js';

type Entry = Record<string, unknown>;

const isRecord = (value: unknown): value is Entry => typeof value === 'object' && value !== null && !Array.isArray(value);
/** What an absent setupTimeoutMinutes meant before #511, for a workspace that had a setup. */
const LEGACY_SETUP_TIMEOUT = '5m';

// setupTimeoutMinutes becomes setupTimeout; a non-number is carried as is, for the parser to refuse by name.
function migratedWorkspace(workspace: unknown): unknown {
  if (!isRecord(workspace)) return workspace;
  const { commands: _commands, setupTimeoutMinutes: minutes, ...rest } = workspace;
  if (minutes !== undefined) return { ...rest, setupTimeout: typeof minutes === 'number' ? `${minutes}m` : minutes };
  return rest.setup === undefined || rest.setupTimeout !== undefined ? rest : { ...rest, setupTimeout: LEGACY_SETUP_TIMEOUT };
}

const sameRun = (a: Entry, b: Entry): boolean => a.command === b.command && JSON.stringify(a.env) === JSON.stringify(b.env);

// One workspace command into the list so far: a same-named identical one gains the workspace, a different one is renamed after its workspace.
// A malformed entry is kept (a record with its workspace), so the parser names its fault.
function gather(list: unknown[], command: unknown, workspace: string): unknown[] {
  if (!isRecord(command)) return [...list, command];
  if (typeof command.name !== 'string' || typeof command.command !== 'string') return [...list, { ...command, workspaces: [workspace] }];
  const twin = list.find((c): c is Entry => isRecord(c) && c.name === command.name);
  if (twin === undefined) return [...list, { ...command, workspaces: [workspace] }];
  if (!sameRun(twin, command)) return [...list, { ...command, name: `${command.name} (${workspace})`, workspaces: [workspace] }];
  return list.map((c) => (c === twin ? { ...twin, workspaces: [...(twin.workspaces as string[]), workspace] } : c));
}

// Every workspace's commands, in workspace order then command order.
const gathered = (workspaces: unknown[]): unknown[] =>
  workspaces.reduce<unknown[]>((list, p) => {
    if (!isRecord(p) || !Array.isArray(p.commands)) return list;
    return (p.commands as unknown[]).reduce<unknown[]>((acc, c) => gather(acc, c, String(p.name)), list);
  }, []);

/** A pre-#511 file (a workspace with a `commands` key) in today's shape; anything else comes back as the same reference. */
export function migrateWorkspaces(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  const workspaces = isRecord(comb) ? comb.workspaces : undefined;
  if (!isRecord(raw) || !isRecord(comb) || !Array.isArray(workspaces)) return raw;
  if (!workspaces.some((p) => isRecord(p) && p.commands !== undefined)) return raw;
  const commands = comb.commands === undefined ? { commands: gathered(workspaces) } : {};
  return { ...raw, comb: { ...comb, workspaces: workspaces.map(migratedWorkspace), ...commands } };
}

/** A pre-#513 file's two viewer switches as onClose. Only menu bar off with stop on close quit; every other mix, a garbage value
 * included, kept the workers running, so it is menuBar. A present onClose wins; the old keys always go. */
export function migrateOnClose(raw: unknown): unknown {
  if (!isRecord(raw) || (raw.menuBar === undefined && raw.stopOnClose === undefined)) return raw;
  const { menuBar, stopOnClose, ...rest } = raw;
  if (rest.onClose !== undefined) return rest;
  return { ...rest, onClose: menuBar === false && stopOnClose === true ? 'quit' : 'menuBar' };
}

// #515: onStart / onFinish went from one action per source to a list per source. A single action object becomes a one-element list;
// a list, and anything malformed (a pre-#286 string, null), passes through for the parser to name. Lossless: every action is kept.
const listed = (map: unknown): unknown =>
  isRecord(map) ? Object.fromEntries(Object.entries(map).map(([source, v]) => [source, isRecord(v) ? [v] : v])) : map;

const needsList = (map: unknown): boolean => isRecord(map) && Object.values(map).some(isRecord);

function migratedStage(stage: unknown): unknown {
  if (!isRecord(stage) || (!needsList(stage.onStart) && !needsList(stage.onFinish))) return stage;
  return { ...stage, ...(stage.onStart === undefined ? {} : { onStart: listed(stage.onStart) }), ...(stage.onFinish === undefined ? {} : { onFinish: listed(stage.onFinish) }) };
}

/** A pre-#515 file's single stage actions as lists; anything else comes back as the same reference. */
export function migrateStageActions(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  const stages = isRecord(comb) ? comb.stages : undefined;
  if (!isRecord(raw) || !isRecord(comb) || !Array.isArray(stages)) return raw;
  if (!stages.some((s) => isRecord(s) && (needsList(s.onStart) || needsList(s.onFinish)))) return raw;
  return { ...raw, comb: { ...comb, stages: stages.map(migratedStage) } };
}

/** The one agent there was before #516: what a file without defaultAgent ran. Frozen, so a later DEFAULT_AGENT change does not rewrite old files. */
const LEGACY_AGENT = 'claude';

/** A pre-#516 file gains defaultAgent: claude; anything else comes back as the same reference. Stages keep no agent: absent = the default. */
export const migrateDefaultAgent = (raw: unknown): unknown => (isRecord(raw) && raw.defaultAgent === undefined ? { ...raw, defaultAgent: LEGACY_AGENT } : raw);

/** A pre-#924 file's claudeArgs becomes agentArgs.claude; a file with neither gets an empty list; claudeArgs goes either way. Today's shape
 * comes back as the same reference; a malformed value passes through for the parser to name. */
export function migrateAgentArgs(raw: unknown): unknown {
  if (!isRecord(raw) || (raw.agentArgs !== undefined && !Object.hasOwn(raw, 'claudeArgs'))) return raw;
  const { claudeArgs, ...rest } = raw;
  return rest.agentArgs !== undefined ? rest : { ...rest, agentArgs: { [LEGACY_AGENT]: claudeArgs ?? [] } };
}

/** The agents there were before #873: what a pre-#482 file's records list. Frozen, as LEGACY_AGENT, so migrateCopilot alone decides copilot's entry. */
const PRE_COPILOT_AGENTS = ['claude', 'codex'];
const everyAgent = <T>(value: T): Record<string, T> => Object.fromEntries(PRE_COPILOT_AGENTS.map((id) => [id, value]));

/** A pre-#482 file gains agentModels with every agent at null (the CLI's own default: what it ran) and agentEnabled with every agent on,
 * whichever it lacks; a present key, a wrong one included, is kept for the parser; a file with both comes back as the same reference. */
export function migrateAgentDefaults(raw: unknown): unknown {
  if (!isRecord(raw) || (raw.agentModels !== undefined && raw.agentEnabled !== undefined)) return raw;
  return {
    ...raw,
    ...(raw.agentModels === undefined ? { agentModels: everyAgent(null) } : {}),
    ...(raw.agentEnabled === undefined ? { agentEnabled: everyAgent(true) } : {}),
  };
}

/** A pre-#927 file's agentArgs gains codex: [] (parseAgentArgs requires every agent). One that has it, or with no agentArgs record (the parser
 * names that), comes back as the same reference. */
export const migrateCodexArgs = (raw: unknown): unknown =>
  (isRecord(raw) && isRecord(raw.agentArgs) && raw.agentArgs.codex === undefined ? { ...raw, agentArgs: { ...raw.agentArgs, codex: [] } } : raw);

// #873: copilot's entry in each agent record: no arguments, the CLI's own model, and off until its hooks land (#608 node 2)
const COPILOT_KEYS = ['agentArgs', 'agentModels', 'agentEnabled'] as const;
const COPILOT_DEFAULT: Record<(typeof COPILOT_KEYS)[number], unknown> = { agentArgs: [], agentModels: null, agentEnabled: false };

/** A pre-#873 file's agent records gain copilot's entry, whichever lack it; a missing or malformed record is the parser's to name. A file with all
 * three comes back as the same reference. */
export function migrateCopilot(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const added = COPILOT_KEYS.flatMap((key) => {
    const record = raw[key];
    return isRecord(record) && record.copilot === undefined ? [[key, { ...record, copilot: COPILOT_DEFAULT[key] }]] : [];
  });
  return added.length === 0 ? raw : { ...raw, ...Object.fromEntries(added) };
}

/** A pre-#1129 file gains agentTiers with every agent of AGENT_IDS and both cells null: no model written, the session's model, which is what
 * ran before. A present key, a wrong one included, comes back as the same reference for the parser. Runs after migrateCopilot. */
export const migrateAgentTiers = (raw: unknown): unknown =>
  (isRecord(raw) && raw.agentTiers === undefined ? { ...raw, agentTiers: Object.fromEntries(AGENT_IDS.map((id) => [id, { cheap: null, strong: null }])) } : raw);

/** A pre-#754 file gains fileIcons with the form's defaults; a present key, a wrong one included, comes back as the same reference for the parser. */
export const migrateFileIcons = (raw: unknown): unknown => (isRecord(raw) && raw.fileIcons === undefined ? { ...raw, fileIcons: FILE_ICONS_DEFAULTS } : raw);

/** #1173: the global template variables; a file from before the key has none. */
export const migrateGlobalVariables = (raw: unknown): unknown => (isRecord(raw) && raw.variables === undefined ? { ...raw, variables: {} } : raw);

/** #1262: the user's variable definitions; a file from before the key has none. */
export const migrateVariableDefinitions = (raw: unknown): unknown => (isRecord(raw) && raw.variableDefinitions === undefined ? { ...raw, variableDefinitions: {} } : raw);

/** #621: a workspace's variable values; one from before the key has none. */
export function migrateWorkspaceValues(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  if (!isRecord(raw) || !isRecord(comb) || !Array.isArray(comb.workspaces)) return raw;
  const isOld = (w: unknown): w is Record<string, unknown> => isRecord(w) && w.variables === undefined;
  if (!comb.workspaces.some(isOld)) return raw;
  return { ...raw, comb: { ...comb, workspaces: comb.workspaces.map((w: unknown) => (isOld(w) ? { ...w, variables: {} } : w)) } };
}

/** #1261: a file from before the key gets false, the default: the Hive's Claude sessions open without the plan sidebar. A present key, a wrong one
 * included, comes back as the same reference for the parser. */
export const migrateClaudePlanSidebar = (raw: unknown): unknown => (isRecord(raw) && raw.claudePlanSidebar === undefined ? { ...raw, claudePlanSidebar: false } : raw);

/** #1392: a file from before the key gets true, the default. A present key, a wrong one included, comes back as the same reference for the parser. */
export const migrateKeepDeletedOut = (raw: unknown): unknown => (isRecord(raw) && raw.keepDeletedOut === undefined ? { ...raw, keepDeletedOut: true } : raw);

/** #976: a file from before the key gets the default. A present key, a wrong one included, comes back as the same reference for the parser. */
export const migrateLinuxStallLimit = (raw: unknown): unknown => (isRecord(raw) && raw.linuxStallLimit === undefined ? { ...raw, linuxStallLimit: LINUX_STALL_LIMIT_DEFAULT } : raw);

/** #1262: a workspace from before the key gets false: nothing is published until the user turns the copy on. */
export function migrateCopyDocuments(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.comb) || !Array.isArray(raw.comb.workspaces)) return raw;
  if (!raw.comb.workspaces.some((w: unknown) => isRecord(w) && w.copyDocuments === undefined)) return raw; // the same reference when nothing changes, as the other migrations
  const workspaces = raw.comb.workspaces.map((w: unknown) => (isRecord(w) && w.copyDocuments === undefined ? { ...w, copyDocuments: false } : w));
  return { ...raw, comb: { ...raw.comb, workspaces } };
}

/** A stage as a file from before #134 writes it (#134): today's keys and the two the migration drops. */
export type LegacyStage = Stage & { onFinish?: Record<string, SourceAction[]>; visible?: number };

const runsCommands = (s: LegacyStage): boolean => hasFixedVerdicts(s); // #877: an evaluate stage too, as test fixtures chain it

// The trigger a stage end fired before #134: an approval, a passed check, or the end of whatever else ran; a wait's is its own (#1191), since a
// flow saved with no transitions (settings-save.ts) comes through here too
const triggerOf = (s: LegacyStage): Pick<Transition, 'when' | 'verdict'> =>
  (s.action === 'wait' ? { when: 'passed' } : s.approval === true ? { when: 'approved' } : runsCommands(s) ? { when: 'verdict', verdict: 'passed' } : { when: 'done' });

const finishOf = (s: LegacyStage): Pick<Transition, 'sources'> => (s.onFinish === undefined || Object.keys(s.onFinish).length === 0 ? {} : { sources: s.onFinish });

/** A pre-#134 stage list as transitions (#134): each pair of consecutive stages by the trigger its first one fired, the last one to end, each
 * with its stage's onFinish. An approval stage's feedback needs none (#757): exitOf loops it back. */
export function transitionsOf(stages: readonly LegacyStage[]): Transition[] {
  return stages.map((s, i): Transition => ({ from: s.name, to: stages[i + 1]?.name ?? END, ...triggerOf(s), ...finishOf(s) }));
}

/** A stage without what #134 retired: onFinish moved to the transitions, visible (the page no longer pages). */
export const stripLegacy = ({ onFinish: _onFinish, visible: _visible, ...stage }: LegacyStage): Stage => stage;

const isLegacyStage = (stage: unknown): stage is LegacyStage => isRecord(stage) && typeof stage.name === 'string';

/** A pre-#134 comb (no transitions) gets them from its stages, in memory; onFinish and visible leave every stage, whether or not the comb had transitions.
 * A comb already in today's shape, or with a stage the parser must name, comes back as the same reference. */
export function migrateTransitions(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  const stages = isRecord(comb) ? comb.stages : undefined;
  if (!isRecord(raw) || !isRecord(comb) || !Array.isArray(stages) || !stages.every(isLegacyStage)) return raw;
  const stale = stages.some((s) => s.onFinish !== undefined || s.visible !== undefined);
  if (comb.transitions !== undefined && !stale) return raw;
  return { ...raw, comb: { ...comb, stages: stages.map(stripLegacy), ...(comb.transitions === undefined ? { transitions: transitionsOf(stages) } : {}) } };
}

/** #727: retired keys. maxConcurrent lives in the state now; shortcuts.toggleAuto named the Hive's auto's key, which is gone, and parseShortcuts
 * refuses an unknown id. A file with neither comes back as the same reference. */
export function migrateRetiredKeys(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const retiredKey = isRecord(raw.shortcuts) && Object.hasOwn(raw.shortcuts, 'toggleAuto');
  if (!Object.hasOwn(raw, 'maxConcurrent') && !retiredKey) return raw;
  const { maxConcurrent: _max, ...rest } = raw;
  if (!retiredKey || !isRecord(raw.shortcuts)) return rest;
  const { toggleAuto: _toggleAuto, ...shortcuts } = raw.shortcuts;
  return { ...rest, shortcuts };
}

/** What a file from before #846 did: every task born in hive, which was always on. Frozen, like LEGACY_AGENT. */
const LEGACY_CREATE_IN = 'hive';

/** A pre-#846 file's Comb gains hiveSource: true and createIn: hive, whichever it lacks; a present key, a wrong one included, is kept for the
 * parser; a file with both comes back as the same reference. */
export function migrateCreateIn(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  if (!isRecord(raw) || !isRecord(comb) || (comb.hiveSource !== undefined && comb.createIn !== undefined)) return raw;
  return { ...raw, comb: { hiveSource: true, createIn: LEGACY_CREATE_IN, ...comb } };
}

/** #564: a flat comb (stages and transitions, no flows) as one main flow, in memory; the next save writes flows. Runs after
 * migrateStageActions and migrateTransitions, which still read the flat pair. It only wraps: a malformed pair is the parser's to name. */
export function migrateFlows(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  if (!isRecord(raw) || !isRecord(comb) || comb.flows !== undefined || comb.stages === undefined) return raw;
  const { stages, transitions, ...rest } = comb;
  return { ...raw, comb: { ...rest, flows: [{ name: MAIN_FLOW, stages, transitions }] } };
}

// The decomposition skill by its command, never a longer name that starts with it
const DECOMPOSITION_COMMAND = /\/hive:decomposition(?![\w-])/;

// #1240: an approval stage that runs the decomposition; a malformed stage is the parser's to name
const runsDecomposition = (stage: unknown): stage is Entry => {
  if (!isRecord(stage) || stage.approval !== true || stage.onApprove !== undefined) return false;
  const prompt = agentPrompt(stage as Pick<Stage, 'action' | 'prompt' | 'skill'>);
  return typeof prompt === 'string' && DECOMPOSITION_COMMAND.test(prompt);
};

/** A pre-#1240 file's decomposition stage that asks for approval gets onApprove: createTasks, which approving it did before the key existed. A
 * present key, [] included, is kept: the user turned it off. A file with nothing to add comes back as the same reference. Runs after
 * migrateFlows. */
export function migrateOnApprove(raw: unknown): unknown {
  const comb = isRecord(raw) ? raw.comb : undefined;
  if (!isRecord(raw) || !isRecord(comb) || !Array.isArray(comb.flows)) return raw;
  const stagesOf = (flow: unknown): unknown[] => (isRecord(flow) && Array.isArray(flow.stages) ? flow.stages : []);
  if (!comb.flows.some((flow) => stagesOf(flow).some(runsDecomposition))) return raw;
  const flows = comb.flows.map((flow: unknown) =>
    (isRecord(flow) && Array.isArray(flow.stages) ? { ...flow, stages: flow.stages.map((s: unknown) => (runsDecomposition(s) ? { ...s, onApprove: ['createTasks'] } : s)) } : flow));
  return { ...raw, comb: { ...comb, flows } };
}

/** Every load-time migration, oldest first: readConfig's one entry point. */
export const migrateConfig = (raw: unknown): unknown => migrateLinuxStallLimit(migrateKeepDeletedOut(migrateWorkspaceValues(migrateCopyDocuments(migrateClaudePlanSidebar(migrateOnApprove(migrateVariableDefinitions(migrateGlobalVariables(migrateFlows(migrateAgentTiers(migrateCopilot(migrateAgentDefaults(migrateCreateIn(migrateRetiredKeys(migrateTransitions(migrateFileIcons(migrateCodexArgs(migrateAgentArgs(migrateDefaultAgent(migrateStageActions(migrateOnClose(migrateWorkspaces(raw))))))))))))))))))))));
