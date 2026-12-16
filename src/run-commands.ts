import { TIMEOUT, timeoutMs } from './timeout.js';
import { isLaunchModel, isSpecializedAgent } from './launch-pick.js';
import { rubricLines, SCORE_MAX } from './stage-agent.js';
import { AGENT_IDS, CI_CHECKS, WAIT_CONDITIONS, type WaitCondition, type AgentId, type CiChecks, type EvaluateRow, ENV_NAME, ON_MISSING, RESERVED_ENV_NAMES, type Command, type CommandImpl, type CommandSemaphore, type OnMissing, type Stage } from './types.js';

// The Comb's run commands in hive.config.json (#300, #511), out of config.ts, which is over 400 lines. The prefix is config.ts's CONFIG_FILE,
// written out: importing it would make config.ts, which calls this parser, and this file import each other.
const FILE = 'hive.config.json';

function fail(field: string, what: string): never {
  throw new Error(`${FILE}: "${field}" ${what}`);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEnv = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((v) => typeof v === 'string');

function trimmed(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? fail(field, 'must be a non-empty string') : text;
}

// A comparison, not a regex class: Biome's noControlCharactersInRegex refuses one in a pattern (see tasks.ts's BAD_SEGMENT).
// The line is one shell line in a terminal (#300): a C0 control character other than tab could end it early or act on the terminal before
// the shell sees shellQuote's own quotes, so a command or an env value carrying one is refused, not sanitized.
export const isControlExceptTab =(c: string): boolean => (c < ' ' && c !== '\t') || c === '\u007f';

function noControlChars(value: string, field: string): string {
  return [...value].some(isControlExceptTab) ? fail(field, 'must not contain control characters') : value;
}

// A name reaches `export NAME=` unquoted, so it is checked here; a value is any string, shellQuoted by ptyCommand. Exported for a workspace's
// own env (#348), which follows the same rules.
export function parseEnv(raw: unknown, field: string): Record<string, string> {
  if (!isEnv(raw)) return fail(field, 'must be an object of strings');
  const bad = Object.keys(raw).find((name) => !ENV_NAME.test(name));
  if (bad !== undefined) fail(`${field}.${bad}`, 'must be a variable name: letters, digits and _, not starting with a digit');
  // #738: a workspace's env now reaches every run, under ptyEnv's names: one of those would be dropped without a word, so it is refused here
  const reserved = Object.keys(raw).find((name) => RESERVED_ENV_NAMES.some((r) => r === name));
  if (reserved !== undefined) fail(`${field}.${reserved}`, 'is set by the Hive and cannot be overridden');
  for (const [name, value] of Object.entries(raw)) noControlChars(value, `${field}.${name}`);
  return { ...raw };
}

/** A timeout key (#511): TIMEOUT's exact text, at most a day; shared by a workspace's setup and a run command. */
export function parseTimeout(raw: unknown, field: string): string {
  return typeof raw === 'string' && TIMEOUT.test(raw) && timeoutMs(raw) !== undefined ? raw : fail(field, 'must be a timeout like "30s", "10m" or "1h", up to 24h');
}

// Is `value` a line's workspace (#755): a name of comb.workspaces, or null for the other workspaces
const isWorkspace = (value: unknown, workspaces: readonly string[]): value is string | null =>
  value === null || (typeof value === 'string' && workspaces.includes(value));

// #796: a line's semaphore names one of commandSemaphores exactly; absent = the line runs at once, and the line gets no key
function parseImpl(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): CommandImpl {
  if (!isRecord(raw)) return fail(field, 'must be an object');
  const { workspace, command, semaphore } = raw;
  if (!isWorkspace(workspace, workspaces)) return fail(`${field}.workspace`, 'must be a workspace of comb.workspaces, or null for the other workspaces');
  const isNamed = typeof semaphore === 'string' && semaphores.includes(semaphore);
  if (semaphore !== undefined && !isNamed) fail(`${field}.semaphore`, 'must name a semaphore of commandSemaphores');
  return { workspace, command: noControlChars(trimmed(command, `${field}.command`), `${field}.command`), ...(typeof semaphore === 'string' ? { semaphore } : {}) };
}

// A command's lines (#755): at least one, each workspace once, null at most once
function parseImpls(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): CommandImpl[] {
  if (!Array.isArray(raw) || raw.length === 0) return fail(field, 'must be a non-empty array of { "workspace", "command" }');
  const impls = raw.map((entry, i) => parseImpl(entry, `${field}[${i}]`, workspaces, semaphores));
  const twice = impls.findIndex((impl, i) => impls.findIndex((other) => other.workspace === impl.workspace) !== i);
  if (twice !== -1) fail(`${field}[${twice}].workspace`, 'must be unique');
  return impls;
}

// #755: no migration (one user, no backward-compat paths): a file from before names what replaced its keys
const GONE_KEYS = ['command', 'workspaces'] as const;

function parseCommand(raw: unknown, field: string, workspaces: readonly string[], semaphores: readonly string[]): Command {
  if (!isRecord(raw)) return fail(field, 'must be an object');
  const gone = GONE_KEYS.find((key) => raw[key] !== undefined);
  if (gone !== undefined) fail(`${field}.${gone}`, 'is gone: a command holds "impls" (one { "workspace", "command" } per workspace, null for the other workspaces) and "menu"');
  const { menu } = raw;
  if (typeof menu !== 'boolean') return fail(`${field}.menu`, 'must be true or false');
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
  if (!Array.isArray(raw)) return fail(field, 'must be an array');
  const commands = raw.map((entry, i) => parseCommand(entry, `${field}[${i}]`, workspaces, semaphores));
  const twice = commands.findIndex((c, i) => commands.findIndex((d) => d.name === c.name) !== i);
  if (twice !== -1) fail(`${field}[${twice}].name`, 'must be unique');
  return commands;
}

// #796: one word, since the name travels in the shim's plain lines (`refused <name> <place>`, node 2.1) that a POSIX shell splits with read; #803: exported, so the form never sends what the parser refuses
export const SEMAPHORE_NAME = /^[A-Za-z0-9_-]+$/;

function parseSemaphore(raw: unknown, field: string): CommandSemaphore {
  if (!isRecord(raw)) return fail(field, 'must be an object');
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!SEMAPHORE_NAME.test(name)) fail(`${field}.name`, 'must be one word of letters, digits, - and _');
  const { limit } = raw;
  // no upper bound: a huge limit only means the semaphore never refuses
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) return fail(`${field}.limit`, 'must be an integer of 1 or more');
  return { name, limit, reservation: parseTimeout(raw.reservation, `${field}.reservation`) };
}

/** The Hive's Command Semaphores (#796): required, [] = none; names unique, compared trimmed. undefined gets the array message, so a file
 * without the key names it. */
export function parseCommandSemaphores(raw: unknown, field = 'commandSemaphores'): CommandSemaphore[] {
  if (!Array.isArray(raw)) return fail(field, 'must be an array');
  const semaphores = raw.map((entry, i) => parseSemaphore(entry, `${field}[${i}]`));
  const twice = semaphores.findIndex((s, i) => semaphores.findIndex((other) => other.name === s.name) !== i);
  if (twice !== -1) fail(`${field}[${twice}].name`, 'must be unique');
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
      if (raw[key] !== undefined) fail(`${field}.${key}`, 'needs "action": "commands"');
    }
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw[key] !== undefined) fail(`${field}.${key}`, 'cannot be combined with "action": "commands"');
  }
  const names = Array.isArray(raw.commands) ? raw.commands.map((name: unknown) => (typeof name === 'string' ? name.trim() : '')) : [];
  if (names.length === 0 || names.includes('') || new Set(names).size !== names.length) fail(`${field}.commands`, 'must be a non-empty array of distinct command names');
  for (const name of names) noControlChars(name, `${field}.commands`);
  const { stopOnFailure, onMissing } = raw;
  if (typeof stopOnFailure !== 'boolean') return fail(`${field}.stopOnFailure`, 'must be true or false');
  if (!isOnMissing(onMissing)) return fail(`${field}.onMissing`, 'must be "fail" or "skip"');
  return { commands: names, stopOnFailure, onMissing };
}

const isCiChecks = (value: unknown): value is CiChecks => CI_CHECKS.some((c) => c === value);
const CI_KEYS = ['ciChecks', 'checks', 'rerunOnce', 'timeout', 'queueTimeout'] as const;

// The list under ciChecks list (#834): names or patterns, trimmed, distinct, non-empty; a check's name reaches log lines and the output
function parseCheckList(raw: unknown, field: string): string[] {
  const names = Array.isArray(raw) ? raw.map((name: unknown) => (typeof name === 'string' ? name.trim() : '')) : [];
  if (names.length === 0 || names.includes('') || new Set(names).size !== names.length) fail(field, 'must be a non-empty array of distinct check names or patterns');
  for (const name of names) noControlChars(name, field);
  return names;
}

// A wait whose conditions hold ci (#1183) takes the CI keys too. Read raw: this runs before parseStageWait, which refuses a bad list
const isCiWait = (raw: Record<string, unknown>): boolean => raw.action === 'wait' && Array.isArray(raw.conditions) && raw.conditions.includes('ci');

/** The CI keys (#834) of a wait-for-CI stage, and of a wait stage checking ci (#1183): which checks count, the list under list only, the re-run switch, all required with
 * either, and the optional wait (absent = no limit) and the optional queue limit (#598); each refused elsewhere. model and session mean nothing next to
 * waitForCi (no agent runs), and parseStageWait refuses them next to wait; a commands stage's keys are parseStageCommands' to refuse. */
export function parseStageCi(raw: Record<string, unknown>, field: string): Pick<Stage, 'ciChecks' | 'checks' | 'rerunOnce' | 'timeout' | 'queueTimeout'> {
  if (raw.action !== 'waitForCi' && !isCiWait(raw)) {
    for (const key of CI_KEYS) {
      if (raw[key] !== undefined) fail(`${field}.${key}`, raw.action === 'wait' ? 'needs "ci" in "conditions"' : 'needs "action": "waitForCi"');
    }
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw.action === 'waitForCi' && raw[key] !== undefined) fail(`${field}.${key}`, 'cannot be combined with "action": "waitForCi"');
  }
  const { ciChecks, rerunOnce } = raw;
  if (!isCiChecks(ciChecks)) return fail(`${field}.ciChecks`, 'must be "required", "all" or "list"');
  if (typeof rerunOnce !== 'boolean') return fail(`${field}.rerunOnce`, 'must be true or false');
  const limits = {
    ...(raw.timeout === undefined ? {} : { timeout: parseTimeout(raw.timeout, `${field}.timeout`) }),
    ...(raw.queueTimeout === undefined ? {} : { queueTimeout: parseTimeout(raw.queueTimeout, `${field}.queueTimeout`) }), // #598
  };
  if (ciChecks === 'list') return { ciChecks, checks: parseCheckList(raw.checks, `${field}.checks`), rerunOnce, ...limits };
  if (raw.checks !== undefined) fail(`${field}.checks`, 'needs "ciChecks": "list"');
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
    if (!isRepositoryPath(repo)) fail(`${field}[${i}]`, 'must be a repository path, as "owner/name"');
    noControlChars(repo, `${field}[${i}]`);
  });
  if (repos.length === 0 || new Set(repos.map((r) => r.toLowerCase())).size !== repos.length) fail(field, 'must be a non-empty list of distinct repositories');
  return repos;
}

/** A wait stage's own keys (#1181): conditions, required with `action: "wait"` and refused without it, a non-empty list of known conditions in
 * WAIT_CONDITIONS order, each once. reviewsExcept (#1184) is optional, with reviews among them only. model and session mean nothing
 * next to it (no agent runs); the CI keys are parseStageCi's. */
export function parseStageWait(raw: Record<string, unknown>, field: string): Pick<Stage, 'conditions' | 'reviewsExcept'> {
  if (raw.action !== 'wait') {
    if (raw.conditions !== undefined) fail(`${field}.conditions`, 'needs "action": "wait"');
    if (raw.reviewsExcept !== undefined) fail(`${field}.reviewsExcept`, 'needs "reviews" in "conditions"');
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw[key] !== undefined) fail(`${field}.${key}`, 'cannot be combined with "action": "wait"');
  }
  const list: unknown = raw.conditions;
  if (list === undefined) return fail(`${field}.conditions`, 'is required with "action": "wait"');
  if (!Array.isArray(list) || list.length === 0) return fail(`${field}.conditions`, 'must be a non-empty list');
  list.forEach((name: unknown, i: number) => {
    if (!WAIT_CONDITIONS.some((c) => c === name)) fail(`${field}.conditions[${i}]`, `must be one of ${WAIT_CONDITIONS.join(', ')}`);
  });
  const conditions = list as WaitCondition[];
  const ordered = WAIT_CONDITIONS.filter((c) => conditions.includes(c));
  if (ordered.length !== conditions.length || ordered.some((c, i) => c !== conditions[i])) fail(`${field}.conditions`, `must list conditions in the order ${WAIT_CONDITIONS.join(', ')}, each once`);
  if (raw.reviewsExcept === undefined) return { conditions };
  if (!conditions.includes('reviews')) fail(`${field}.reviewsExcept`, 'needs "reviews" in "conditions"');
  return { conditions, reviewsExcept: parseReviewsExcept(raw.reviewsExcept, `${field}.reviewsExcept`) };
}

const EVALUATE_KEYS = ['reviewers', 'judge', 'threshold', 'rubric'] as const;
const isAgentId = (value: unknown): value is AgentId => AGENT_IDS.some((a) => a === value);

// One reviewer or the judge (#877): an agent, its optional model and specialized agent as LaunchPick takes them, and a reviewer's focus. The
// model and the agent's name reach an argv, so they get the run picks' own shape checks
function parseRow(raw: unknown, field: string, isJudge: boolean): EvaluateRow {
  if (!isRecord(raw)) return fail(field, 'must be an object');
  if (!isAgentId(raw.agent)) return fail(`${field}.agent`, `must be one of: ${AGENT_IDS.join(', ')}`);
  if (raw.model !== undefined && !isLaunchModel(raw.model)) fail(`${field}.model`, 'must be a model name');
  if (raw.specializedAgent !== undefined && !isSpecializedAgent(raw.specializedAgent)) fail(`${field}.specializedAgent`, 'must be hive:<name>, lowercase letters, digits and hyphens');
  if (isJudge && raw.focus !== undefined) fail(`${field}.focus`, 'is a reviewer\'s: the judge has none');
  const picks = { agent: raw.agent, ...(typeof raw.model === 'string' ? { model: raw.model } : {}), ...(typeof raw.specializedAgent === 'string' ? { specializedAgent: raw.specializedAgent } : {}) };
  return isJudge ? picks : { ...picks, focus: trimmed(raw.focus, `${field}.focus`) };
}

/** An evaluate stage's own keys (#877): its reviewers (none is fine: the judge reads the work alone), its judge, a 0..10 threshold and a rubric
 * with at least one dimension, all required with `action: "evaluate"` and refused without it. model and session mean nothing next to it (each
 * row picks its own); the other actions' keys are their parsers' to refuse. */
export function parseStageEvaluate(raw: Record<string, unknown>, field: string): Pick<Stage, 'reviewers' | 'judge' | 'threshold' | 'rubric'> {
  if (raw.action !== 'evaluate') {
    for (const key of EVALUATE_KEYS) {
      if (raw[key] !== undefined) fail(`${field}.${key}`, 'needs "action": "evaluate"');
    }
    return {};
  }
  for (const key of ['model', 'session'] as const) {
    if (raw[key] !== undefined) fail(`${field}.${key}`, 'cannot be combined with "action": "evaluate"');
  }
  if (!Array.isArray(raw.reviewers)) return fail(`${field}.reviewers`, 'must be an array of reviewers');
  const reviewers = raw.reviewers.map((row: unknown, i) => parseRow(row, `${field}.reviewers[${i}]`, false));
  const judge = parseRow(raw.judge, `${field}.judge`, true);
  const { threshold, rubric } = raw;
  if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0 || threshold > SCORE_MAX) return fail(`${field}.threshold`, `must be an integer from 0 to ${SCORE_MAX}`);
  if (typeof rubric !== 'string' || rubricLines(rubric).length === 0) return fail(`${field}.rubric`, 'must hold at least one dimension: a non-blank line');
  return { reviewers, judge, threshold, rubric };
}
