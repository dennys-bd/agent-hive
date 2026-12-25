import { TIMEOUT, timeoutMs } from './timeout.js';
import { isLaunchModel, isSpecializedAgent } from './launch-pick.js';
import { rubricLines, SCORE_MAX } from './stage-agent.js';
import { failField } from './reason.js';
import { AGENT_IDS, CI_CHECKS, WAIT_CONDITIONS, type WaitCondition, type AgentId, type CiChecks, type EvaluateRow, ENV_NAME, ON_MISSING, RESERVED_ENV_NAMES, type Command, type CommandImpl, type CommandSemaphore, type OnMissing, type Stage } from './types.js';

// The Comb's run commands in hive.config.json (#300, #511), out of config.ts, which is over 400 lines.

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEnv = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((v) => typeof v === 'string');

function trimmed(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? failField(field, 'nonEmptyString') : text;
}

// A comparison, not a regex class: Biome's noControlCharactersInRegex refuses one in a pattern (see tasks.ts's BAD_SEGMENT).
// The line is one shell line in a terminal (#300): a C0 control character other than tab could end it early or act on the terminal before
// the shell sees shellQuote's own quotes, so a command or an env value carrying one is refused, not sanitized.
export const isControlExceptTab =(c: string): boolean => (c < ' ' && c !== '\t') || c === '\u007f';

function noControlChars(value: string, field: string): string {
  return [...value].some(isControlExceptTab) ? failField(field, 'controlCharacters') : value;
}

// A name reaches `export NAME=` unquoted, so it is checked here; a value is any string, shellQuoted by ptyCommand. Exported for a workspace's
// own env (#348), which follows the same rules.
export function parseEnv(raw: unknown, field: string): Record<string, string> {
  if (!isEnv(raw)) return failField(field, 'objectOfStrings');
  const bad = Object.keys(raw).find((name) => !ENV_NAME.test(name));
  if (bad !== undefined) failField(`${field}.${bad}`, 'envName');
  // #738: a workspace's env now reaches every run, under ptyEnv's names: one of those would be dropped without a word, so it is refused here
  const reserved = Object.keys(raw).find((name) => RESERVED_ENV_NAMES.some((r) => r === name));
  if (reserved !== undefined) failField(`${field}.${reserved}`, 'envReserved');
  for (const [name, value] of Object.entries(raw)) noControlChars(value, `${field}.${name}`);
  return { ...raw };
}

/** A timeout key (#511): TIMEOUT's exact text, at most a day; shared by a workspace's setup and a run command. */
export function parseTimeout(raw: unknown, field: string): string {
  return typeof raw === 'string' && TIMEOUT.test(raw) && timeoutMs(raw) !== undefined ? raw : failField(field, 'timeout');
}

// Is `value` a line's workspace (#755): a name of comb.workspaces, or null for the other workspaces
const isWorkspace = (value: unknown, workspaces: readonly string[]): value is string | null =>
  value === null || (typeof value === 'string' && workspaces.includes(value));

// #796: a line's semaphore names one of commandSemaphores exactly; absent = the line runs at once, and the line gets no key
function parseImpl(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): CommandImpl {
  if (!isRecord(raw)) return failField(field, 'object');
  const { workspace, command, semaphore } = raw;
  if (!isWorkspace(workspace, workspaces)) return failField(`${field}.workspace`, 'lineWorkspace');
  const isNamed = typeof semaphore === 'string' && semaphores.includes(semaphore);
  if (semaphore !== undefined && !isNamed) failField(`${field}.semaphore`, 'lineSemaphore');
  return { workspace, command: noControlChars(trimmed(command, `${field}.command`), `${field}.command`), ...(typeof semaphore === 'string' ? { semaphore } : {}) };
}

// A command's lines (#755): at least one, each workspace once, null at most once
function parseImpls(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): CommandImpl[] {
  if (!Array.isArray(raw) || raw.length === 0) return failField(field, 'impls');
  const impls = raw.map((entry, i) => parseImpl(entry, `${field}[${i}]`, workspaces, semaphores));
  const twice = impls.findIndex((impl, i) => impls.findIndex((other) => other.workspace === impl.workspace) !== i);
  if (twice !== -1) failField(`${field}[${twice}].workspace`, 'unique');
  return impls;
}

// #755: no migration (one user, no backward-compat paths): a file from before names what replaced its keys
const GONE_KEYS = ['command', 'workspaces'] as const;

function parseCommand(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): Command {
  if (!isRecord(raw)) return failField(field, 'object');
  const gone = GONE_KEYS.find((key) => raw[key] !== undefined);
  if (gone !== undefined) failField(`${field}.${gone}`, 'commandKeyGone');
  const { menu } = raw;
  if (typeof menu !== 'boolean') return failField(`${field}.menu`, 'trueOrFalse');
  return {
    name: noControlChars(trimmed(raw.name, `${field}.name`), `${field}.name`), // #755: a name reaches log lines and console headers
    impls: parseImpls(raw.impls, `${field}.impls`, workspaces, semaphores),
    menu,
    env: parseEnv(raw.env, `${field}.env`),
    ...(raw.timeout === undefined ? {} : { timeout: parseTimeout(raw.timeout, `${field}.timeout`) }),
  };
}

/** The Comb's commands (#300, #511, #755): required, [] = nothing to run; names unique in the Comb, compared trimmed; each with its lines over
 * `workspaces`, a line's semaphore one of `semaphores` (#796). */
export function parseCommands(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): Command[] {
  if (!Array.isArray(raw)) return failField(field, 'array');
  const commands = raw.map((entry, i) => parseCommand(entry, `${field}[${i}]`, workspaces, semaphores));
  const twice = commands.findIndex((c, i) => commands.findIndex((d) => d.name === c.name) !== i);
  if (twice !== -1) failField(`${field}[${twice}].name`, 'unique');
  return commands;
}

// #796: one word, since the name travels in the shim's plain lines (`refused <name> <place>`, node 2.1) that a POSIX shell splits with read; #803: exported, so the form never sends what the parser refuses
export const SEMAPHORE_NAME = /^[A-Za-z0-9_-]+$/;

function parseSemaphore(raw: unknown, field: string): CommandSemaphore {
  if (!isRecord(raw)) return failField(field, 'object');
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!SEMAPHORE_NAME.test(name)) failField(`${field}.name`, 'semaphoreName');
  const { limit } = raw;
  // no upper bound: a huge limit only means the semaphore never refuses
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) return failField(`${field}.limit`, 'integerOneOrMore');
  return { name, limit, reservation: parseTimeout(raw.reservation, `${field}.reservation`) };
}

/** The Hive's Command Semaphores (#796): required, [] = none; names unique, compared trimmed. undefined gets the array message, so a file
 * without the key names it. */
export function parseCommandSemaphores(raw: unknown, field = 'commandSemaphores'): CommandSemaphore[] {
  if (!Array.isArray(raw)) return failField(field, 'array');
  const semaphores = raw.map((entry, i) => parseSemaphore(entry, `${field}[${i}]`));
  const twice = semaphores.findIndex((s, i) => semaphores.findIndex((other) => other.name === s.name) !== i);
  if (twice !== -1) failField(`${field}[${twice}].name`, 'unique');
  return semaphores;
}

/** The line `command` runs in `workspace` (#755): the workspace's own, else the other workspaces' one; undefined = the command does not exist
 * there. The one rule the server and the page both import. #798: `resolveImpl` keeps the line whole, so the semaphores read its semaphore. */
export const resolveImpl = (command: Pick<Command, 'impls'>, workspace: string): CommandImpl | undefined =>
  command.impls.find((i) => i.workspace === workspace) ?? command.impls.find((i) => i.workspace === null);

export const resolveCommand = (command: Pick<Command, 'impls'>, workspace: string): string | undefined => resolveImpl(command, workspace)?.command;

/** A command as it runs in one workspace (#755): its line there in place of its lines per workspace, so a launch reads `.command` as before. */
export type ResolvedCommand = Omit<Command, 'impls' | 'menu'> & { command: string };

/** What the task menu and the detail panel offer in `workspace` (#511, #755), in comb.commands order: menu on and a line there. What
 * State.commands lists and POST /run accepts. */
export const commandsIn = (commands: readonly Command[], workspace: string): Command[] =>
  commands.filter((c) => c.menu && resolveCommand(c, workspace) !== undefined);

/** The command `name` as it runs in `workspace` (#511, #755), menu or not; undefined when the Comb lacks it or it has no line there, so a raced
 * click or a stage never runs it elsewhere. */
export function commandIn(commands: readonly Command[], workspace: string, name: string): ResolvedCommand | undefined {
  const found = commands.find((c) => c.name === name);
  const line = found === undefined ? undefined : resolveCommand(found, workspace);
  if (found === undefined || line === undefined) return undefined;
  const { impls: _impls, menu: _menu, ...rest } = found;
  return { ...rest, command: line };
}

const isOnMissing = (value: unknown): value is OnMissing => ON_MISSING.some((m) => m === value);
const COMMANDS_KEYS = ['commands', 'stopOnFailure', 'onMissing'] as const;

/** A commands stage's own keys (#755): the names it runs, in order, non-empty, trimmed and distinct, its switch and what a missing line does,
 * all required with `action: "commands"` and refused without it; model and session mean nothing next to it (no agent runs). A name is not
 * looked up here: one removed from comb.commands must not make the file unloadable, so the stage fails when it runs instead. */
export function parseStageCommands(raw: Record<string, unknown>, field: string): { commands?: string[]; stopOnFailure?: boolean; onMissing?: OnMissing } {
  if (raw.action !== 'commands') {
    for (const key of COMMANDS_KEYS) {
      if (raw[key] !== undefined) failField(`${field}.${key}`, 'needs', { other: '"action": "commands"' });
    }
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw[key] !== undefined) failField(`${field}.${key}`, 'notWith', { other: '"action": "commands"' });
  }
  const names = Array.isArray(raw.commands) ? raw.commands.map((name: unknown) => (typeof name === 'string' ? name.trim() : '')) : [];
  if (names.length === 0 || names.includes('') || new Set(names).size !== names.length) failField(`${field}.commands`, 'commandNames');
  for (const name of names) noControlChars(name, `${field}.commands`);
  const { stopOnFailure, onMissing } = raw;
  if (typeof stopOnFailure !== 'boolean') return failField(`${field}.stopOnFailure`, 'trueOrFalse');
  if (!isOnMissing(onMissing)) return failField(`${field}.onMissing`, 'failOrSkip');
  return { commands: names, stopOnFailure, onMissing };
}

const isCiChecks = (value: unknown): value is CiChecks => CI_CHECKS.some((c) => c === value);
const CI_KEYS = ['ciChecks', 'checks', 'rerunOnce', 'timeout', 'queueTimeout'] as const;

// The list under ciChecks list (#834): names or patterns, trimmed, distinct, non-empty; a check's name reaches log lines and the output
function parseCheckList(raw: unknown, field: string): string[] {
  const names = Array.isArray(raw) ? raw.map((name: unknown) => (typeof name === 'string' ? name.trim() : '')) : [];
  if (names.length === 0 || names.includes('') || new Set(names).size !== names.length) failField(field, 'checkNames');
  for (const name of names) noControlChars(name, field);
  return names;
}

// The one stage that takes the CI keys (#1183): a wait whose conditions hold ci. Read raw: this runs before parseStageWait, which refuses a bad list
const isCiWait = (raw: Record<string, unknown>): boolean => raw.action === 'wait' && Array.isArray(raw.conditions) && raw.conditions.includes('ci');

/** The CI keys (#834) of a wait stage checking ci (#1183): which checks count, the list under list only, the re-run switch, all required with it,
 * and the optional wait (absent = no limit) and the optional queue limit (#598); each refused elsewhere. */
export function parseStageCi(raw: Record<string, unknown>, field: string): Pick<Stage, 'ciChecks' | 'checks' | 'rerunOnce' | 'timeout' | 'queueTimeout'> {
  if (!isCiWait(raw)) {
    for (const key of CI_KEYS) {
      if (raw[key] === undefined) continue;
      if (raw.action === 'wait') failField(`${field}.${key}`, 'needsIn', { item: 'ci', list: 'conditions' });
      failField(`${field}.${key}`, 'needsCiWait');
    }
    return {};
  }
  const { ciChecks, rerunOnce } = raw;
  if (!isCiChecks(ciChecks)) return failField(`${field}.ciChecks`, 'ciChecks');
  if (typeof rerunOnce !== 'boolean') return failField(`${field}.rerunOnce`, 'trueOrFalse');
  const limits = {
    ...(raw.timeout === undefined ? {} : { timeout: parseTimeout(raw.timeout, `${field}.timeout`) }),
    ...(raw.queueTimeout === undefined ? {} : { queueTimeout: parseTimeout(raw.queueTimeout, `${field}.queueTimeout`) }), // #598
  };
  if (ciChecks === 'list') return { ciChecks, checks: parseCheckList(raw.checks, `${field}.checks`), rerunOnce, ...limits };
  if (raw.checks !== undefined) failField(`${field}.checks`, 'needs', { other: '"ciChecks": "list"' });
  return { ciChecks, rerunOnce, ...limits };
}

/** A repository as prRepo reads it off a PR's link (#1184): two or more segments, none blank: owner/name on GitHub, the full path on GitLab. The
 * stage editor's field reads it too (#1187). */
export const isRepositoryPath = (path: string): boolean => {
  const segments = path.split('/');
  return segments.length >= 2 && segments.every((segment) => segment.trim() !== '');
};

// #1184: only the shape: a repository the Hive does not know holds nothing. Distinct but for case, as the match ignores it
function parseReviewsExcept(raw: unknown, field: string): string[] {
  const repos = Array.isArray(raw) ? raw.map((repo: unknown) => (typeof repo === 'string' ? repo.trim() : '')) : [];
  repos.forEach((repo, i) => {
    if (!isRepositoryPath(repo)) failField(`${field}[${i}]`, 'repositoryPath');
    noControlChars(repo, `${field}[${i}]`);
  });
  if (repos.length === 0 || new Set(repos.map((r) => r.toLowerCase())).size !== repos.length) failField(field, 'repositories');
  return repos;
}

/** A wait stage's own keys (#1181): conditions, required with `action: "wait"` and refused without it, a non-empty list of known conditions in
 * WAIT_CONDITIONS order, each once. reviewsExcept (#1184) is optional, with reviews among them only. model and session mean nothing
 * next to it (no agent runs); the CI keys are parseStageCi's. */
export function parseStageWait(raw: Record<string, unknown>, field: string): Pick<Stage, 'conditions' | 'reviewsExcept'> {
  if (raw.action !== 'wait') {
    if (raw.conditions !== undefined) failField(`${field}.conditions`, 'needs', { other: '"action": "wait"' });
    if (raw.reviewsExcept !== undefined) failField(`${field}.reviewsExcept`, 'needsIn', { item: 'reviews', list: 'conditions' });
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw[key] !== undefined) failField(`${field}.${key}`, 'notWith', { other: '"action": "wait"' });
  }
  const list: unknown = raw.conditions;
  if (list === undefined) return failField(`${field}.conditions`, 'conditionsRequired');
  if (!Array.isArray(list) || list.length === 0) return failField(`${field}.conditions`, 'nonEmptyList');
  list.forEach((name: unknown, i: number) => {
    if (!WAIT_CONDITIONS.some((c) => c === name)) failField(`${field}.conditions[${i}]`, 'trigger', { values: WAIT_CONDITIONS.join(', ') });
  });
  const conditions = list as WaitCondition[];
  const ordered = WAIT_CONDITIONS.filter((c) => conditions.includes(c));
  if (ordered.length !== conditions.length || ordered.some((c, i) => c !== conditions[i])) failField(`${field}.conditions`, 'conditionsOrder', { values: WAIT_CONDITIONS.join(', ') });
  if (raw.reviewsExcept === undefined) return { conditions };
  if (!conditions.includes('reviews')) failField(`${field}.reviewsExcept`, 'needsIn', { item: 'reviews', list: 'conditions' });
  return { conditions, reviewsExcept: parseReviewsExcept(raw.reviewsExcept, `${field}.reviewsExcept`) };
}

const EVALUATE_KEYS = ['reviewers', 'judge', 'threshold', 'rubric'] as const;
const isAgentId = (value: unknown): value is AgentId => AGENT_IDS.some((a) => a === value);

// One reviewer or the judge (#877): an agent, its optional model and specialized agent as LaunchPick takes them, and a reviewer's focus. The
// model and the agent's name reach an argv, so they get the run picks' own shape checks
function parseRow(raw: unknown, field: string, isJudge: boolean): EvaluateRow {
  if (!isRecord(raw)) return failField(field, 'object');
  if (!isAgentId(raw.agent)) return failField(`${field}.agent`, 'oneOf', { values: AGENT_IDS.join(', ') });
  if (raw.model !== undefined && !isLaunchModel(raw.model)) failField(`${field}.model`, 'modelName');
  if (raw.specializedAgent !== undefined && !isSpecializedAgent(raw.specializedAgent)) failField(`${field}.specializedAgent`, 'specializedAgent');
  if (isJudge && raw.focus !== undefined) failField(`${field}.focus`, 'judgeFocus');
  const picks = { agent: raw.agent, ...(typeof raw.model === 'string' ? { model: raw.model } : {}), ...(typeof raw.specializedAgent === 'string' ? { specializedAgent: raw.specializedAgent } : {}) };
  return isJudge ? picks : { ...picks, focus: trimmed(raw.focus, `${field}.focus`) };
}

/** An evaluate stage's own keys (#877): its reviewers (none is fine: the judge reads the work alone), its judge, a 0..10 threshold and a rubric
 * with at least one dimension, all required with `action: "evaluate"` and refused without it. model and session mean nothing next to it (each
 * row picks its own); the other actions' keys are their parsers' to refuse. */
export function parseStageEvaluate(raw: Record<string, unknown>, field: string): Pick<Stage, 'reviewers' | 'judge' | 'threshold' | 'rubric'> {
  if (raw.action !== 'evaluate') {
    for (const key of EVALUATE_KEYS) {
      if (raw[key] !== undefined) failField(`${field}.${key}`, 'needs', { other: '"action": "evaluate"' });
    }
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw[key] !== undefined) failField(`${field}.${key}`, 'notWith', { other: '"action": "evaluate"' });
  }
  if (!Array.isArray(raw.reviewers)) return failField(`${field}.reviewers`, 'reviewers');
  const reviewers = raw.reviewers.map((row: unknown, i) => parseRow(row, `${field}.reviewers[${i}]`, false));
  const judge = parseRow(raw.judge, `${field}.judge`, true);
  const { threshold, rubric } = raw;
  if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0 || threshold > SCORE_MAX) return failField(`${field}.threshold`, 'intRange', { min: 0, max: SCORE_MAX });
  if (typeof rubric !== 'string' || rubricLines(rubric).length === 0) return failField(`${field}.rubric`, 'rubric');
  return { reviewers, judge, threshold, rubric };
}
