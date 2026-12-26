// The Hive's one headless agent run (#330): a prompt in on stdin, the agent's final answer out. It runs in a fresh temp folder of its own
// (mkdtemp: 0700), or, given cwd, in that folder with the temp folder holding only the schema and Codex's answer (#877); with readOnlyTools
// the agent reads but nothing is written to a worktree. Ask the agent (#330) and the template reviewer (#328) pass no cwd, so no repository's
// CLAUDE.md / AGENTS.md reaches them; an evaluation (#877) passes the task's worktree, where Claude Code runs --restricted (the worktree's own
// settings and hooks never load, nor its CLAUDE.md, which the prompt names instead).
// A Copilot run gets a Copilot home of its own inside the temp folder (#877): a fresh home trusts no folder, so the worktree's hooks never load,
// and Copilot's session folder goes with the run. Each agent's flags and answer are its runner's.
// #1333: with a distro's machine the same run happens there, through that machine: its folder, its process and its answer.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AccountEnvDeps, AccountError, accountEnv, refusalLine } from './account-env.js';
import { AGENTS, distroDirs } from './agents.js';
import { agentDirs } from './agents/command.js';
import { runners } from './agents/registry.js';
import { type ExecLookup, resolveExec } from './exec-path.js';
import { type Process, type Ran, runOn } from './format-run.js';
import { type Machine, pathsOf } from './machine.js';
import { isLocal } from './machine-fs.js';
import { runDetached } from './machine-run.js';
import { isUnavailable } from './machines.js';
import { withoutHiveEnv } from './spawn.js';
import { type AgentId, EDITOR_FILE_MAX, type Workspace } from './types.js';

export const HEADLESS_TIMEOUT_MS = 180_000;
const SCHEMA_FILE = 'schema.json';
const ANSWER_FILE = 'answer.txt';
const FILE_MODE = 0o600; // the schema; the folder's 0700 already keeps the answer this user's
const DIR_PREFIX = 'hive-headless-';
const MACHINE_GONE = 'machine unavailable';

// timeoutMs: the run's own (#877); HeadlessDeps.timeoutMs, the tests' override, still wins over it. workspace: the task's (#1049), whose
// origin picks the GitLab account; only an evaluation passes one, the one headless run in a task's worktree
// machine (#1333): where the run goes, a cwd being a folder there; absent or local, this computer
export interface HeadlessInput { agent: AgentId; model?: string; prompt: string; schema: object; signal: AbortSignal; cwd?: string; readOnlyTools?: true; mcpConfig?: string; allowedTools?: readonly string[]; outsideRepo?: true; timeoutMs?: number; workspace?: Workspace; machine?: Machine }
type HeadlessFailure = { failure: string; detail: string };
export type HeadlessResult = { answer: string } | HeadlessFailure;
/** `account` is every caller's (#953): the live selection and the credential store. The rest are the tests' seams: the env (a fake CLI first on
 *  its PATH), the folder the run's temp folder goes in, a shorter timeout, and the platform and file system the agent is looked up with (#633). */
export interface HeadlessDeps { account: AccountEnvDeps; env?: NodeJS.ProcessEnv; tmpRoot?: string; timeoutMs?: number; platform?: NodeJS.Platform; isFile?: (file: string) => boolean }

/** What a test injects; every caller adds the live account deps. */
export type HeadlessSeams = Omit<HeadlessDeps, 'account'>;

const DETAIL_TAIL = 2048;

// What the caller logs on a failure: the end of stderr, then of stdout. Only the end: codex exec echoes the whole prompt (the item's text)
// at the start of its stderr, which hive.log has no use for
const tail = (text: string): string => text.slice(-DETAIL_TAIL);
const detailOf = (ran: Ran): string => [tail(ran.stderr), tail(ran.stdout?.toString('utf8') ?? '')].filter((part) => part !== '').join('\n');

/** What runOn starts for `agent` (#633): the resolver's file and args, looked up in the child's own env, so its PATH decides; on win32
 *  Claude's install folder first, and a Codex .cmd through the .cmd runner, verbatim. A name found nowhere, or an argument cmd.exe cannot
 *  carry, is the run's failure, with the resolver's words: they name the tool and never an argument's value. */
export function headlessProcess(agent: AgentId, args: string[], env: NodeJS.ProcessEnv, lookup: Pick<ExecLookup, 'platform' | 'isFile'>): Process | HeadlessFailure {
  const name = AGENTS[agent].command;
  try {
    const resolved = resolveExec(name, args, { ...lookup, env, dirs: agentDirs(name, lookup.platform, env) });
    return { command: resolved.file, args: [...resolved.args], env: { ...env, ...resolved.env }, ...(resolved.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) };
  } catch (err) {
    return { failure: err instanceof Error ? err.message : String(err), detail: '' };
  }
}

// #953: the run's account env, before its folder exists; a refused account runs nothing and is the run's failure, any other error a throw
async function headlessAccount(input: Pick<HeadlessInput, 'agent' | 'workspace'>, deps: AccountEnvDeps): Promise<{ env: Record<string, string> } | HeadlessFailure> {
  try {
    return await accountEnv({ agent: input.agent, ...(input.workspace === undefined ? {} : { workspace: input.workspace }) }, deps);
  } catch (err) {
    if (err instanceof AccountError) return { failure: refusalLine(err), detail: '' };
    throw err;
  }
}

// Where a run happens (#1333): its folder, its files and its process. processOf's added is what the run adds: the account's env, then the runner's
interface Place {
  paths: Machine['paths'];
  run: Machine['run'];
  makeDir(): Promise<string>;
  write(path: string, text: string): Promise<void>;
  readAnswer(path: string): Promise<string | undefined>; // only Codex writes one
  remove(dir: string): Promise<void>;
  processOf(agent: AgentId, args: string[], added: Record<string, string>): Process | HeadlessFailure;
}

// #877: what the run adds goes over the Hive-free env before the lookup: the child's PATH and Copilot's own home both come from it
const localPlace = (deps: HeadlessDeps): Place => ({
  paths: pathsOf(process.platform),
  run: runDetached,
  makeDir: () => mkdtemp(join(deps.tmpRoot ?? tmpdir(), DIR_PREFIX)),
  write: (path, text) => writeFile(path, text, { mode: FILE_MODE }),
  readAnswer: (path) => readFile(path, 'utf8').catch(() => undefined),
  remove: (dir) => rm(dir, { recursive: true, force: true }),
  processOf: (agent, args, added) =>
    headlessProcess(agent, args, { ...withoutHiveEnv(deps.env ?? process.env), ...added }, { platform: deps.platform ?? process.platform, isFile: deps.isFile }),
});

// The helper lays the env over its own, so nothing of this computer's crosses. PATH: the folders the agent was looked for in, so one that is
// only in ~/.local/bin starts and a shim on a Windows drive does not
function distroPlace({ fs, paths, run, info }: Machine): Place {
  const { tmpdir: tmp, path, homedir } = info();
  const PATH = distroDirs(path, homedir).join(':');
  return {
    paths, run,
    makeDir: () => fs.mkdtemp(paths.join(tmp, DIR_PREFIX)),
    write: (file, text) => fs.writeFile(file, text, { mode: FILE_MODE }),
    readAnswer: (file) => fs.readFile(file, { maxBytes: EDITOR_FILE_MAX, encoding: 'utf8' }).catch((err: unknown) => {
      if (isUnavailable(err)) throw err; // a dead link, not a missing file
      return undefined;
    }),
    remove: (dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined), // what the run answered is worth more than its folder
    processOf: (agent, args, added) => ({ command: AGENTS[agent].command, args, env: { PATH, ...added } }),
  };
}

// The run inside its folder. #953: the account's env under the runner's, so the runner's own home (Copilot) stays last
async function runIn(place: Place, dir: string, input: HeadlessInput, accountVars: Record<string, string>, timeoutMs: number): Promise<HeadlessResult> {
  const runner = runners[input.agent];
  const { paths } = place;
  const schema = JSON.stringify(input.schema);
  const run = {
    dir, schema, paths, schemaPath: paths.join(dir, SCHEMA_FILE), answerPath: paths.join(dir, ANSWER_FILE), ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }), ...(input.readOnlyTools ? { readOnlyTools: true as const } : {}),
    ...(input.mcpConfig === undefined ? {} : { mcpConfig: input.mcpConfig }), ...(input.allowedTools === undefined ? {} : { allowedTools: input.allowedTools }),
    ...(input.outsideRepo ? { outsideRepo: true as const } : {}),
  };
  await place.write(run.schemaPath, schema);
  const proc = place.processOf(input.agent, runner.headless(run), { ...accountVars, ...runner.headlessEnv(run) });
  if ('failure' in proc) return proc;
  const ran = await runOn(place.run, proc, runner.headlessPrompt(input.prompt, schema), input.cwd ?? dir, timeoutMs, input.signal);
  if (ran.failure !== undefined) return { failure: ran.failure, detail: detailOf(ran) };
  const answer = runner.headlessAnswer(ran.stdout?.toString('utf8') ?? '', await place.readAnswer(run.answerPath));
  return answer === undefined ? { failure: 'no answer', detail: detailOf(ran) } : { answer };
}

// The folder made, used and removed. Not after an unavailable machine: any call on a distro starts its helper again, so the cleanup would
// wake one that was shut down. What stays there holds no token
async function runAt(place: Place, input: HeadlessInput, accountVars: Record<string, string>, timeoutMs: number): Promise<HeadlessResult> {
  const dir = await place.makeDir();
  let isGone = false;
  try {
    return await runIn(place, dir, input, accountVars, timeoutMs);
  } catch (err) {
    isGone = isUnavailable(err);
    throw err;
  } finally {
    if (!isGone) await place.remove(dir);
  }
}

/** One headless run of `input.agent`, on input.machine (#1333) or this computer. Leaves its folder behind only on a machine that went away;
 *  throws only when the folder itself cannot be made or written, or when a provider fails with anything but AccountError. */
export async function runHeadless(input: HeadlessInput, deps: HeadlessDeps): Promise<HeadlessResult> {
  const account = await headlessAccount(input, deps.account);
  if ('failure' in account) return account;
  const timeoutMs = deps.timeoutMs ?? input.timeoutMs ?? HEADLESS_TIMEOUT_MS;
  try {
    const place = input.machine === undefined || isLocal(input.machine) ? localPlace(deps) : distroPlace(input.machine);
    return await runAt(place, input, account.env, timeoutMs);
  } catch (err) {
    if (isUnavailable(err)) return { failure: MACHINE_GONE, detail: err.message };
    throw err;
  }
}
