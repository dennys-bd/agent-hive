// A new empty workspace's folder (#1400): whether it can be made, and step 1, which makes it with a repository on main and an empty README in
// its first commit. The check only reads, and never waits for a distro; step 1 runs the same checks again before it writes anything.
import type { Machine, MachineFor } from './machine.js';
import { isUnavailable, waitRefusal } from './machines.js';
import { NEW_WORKSPACE_BRANCH, type NewWorkspaceCheck, type NewWorkspacePlace, type NewWorkspaceProblem } from './new-workspace-types.js';
import { samePath } from './same-path.js';
import type { Refusal } from './server-tasks.js';
import { atHome } from './settings-place.js';
import { WORKSPACE_NAME } from './tasks.js';
import type { Exec, MachineId, Workspace } from './types.js';
import { gitOrWords, wordsOf } from './worktree-base.js';
import { placeOf, type WslFacts } from './workspace-place.js';

const HOME = '~';
const README = 'README.md';
const GIT_LIMIT_MS = 60_000; // a commit may sign or run the user's hooks
export const WORDS_MAX = 500;
const DENIED = new Set<unknown>(['EACCES', 'EPERM', 'EROFS']);

export interface NewFolderDeps {
  machineFor: MachineFor;
  facts(): Promise<WslFacts>;
  workspaces(): readonly Pick<Workspace, 'name' | 'path' | 'machine'>[]; // the live config's
  refusalOf(machine: MachineId): Promise<Refusal | undefined>; // distroRefusal's: it lists, and wakes nothing
  hold?(machine: MachineId): () => void; // the machine is in use until the call it answers, so a distro no workspace names gets its Node
}
export type FolderAnswer = { path: string; machine: MachineId } | { problems: NewWorkspaceProblem[] } | { words: string };

interface Spot { id: MachineId; machine: Machine; parent: string } // parent as written, ~ included
type Located = { problems: NewWorkspaceProblem[]; spot?: Spot; isReachable: boolean };

const isHome = (path: string): boolean => path === HOME || path.startsWith(`${HOME}/`);
const isNamed = (name: string): boolean => WORKSPACE_NAME.test(name);
const machineProblem = (refusal: Refusal): NewWorkspaceProblem => ({ code: 'machine', reason: refusal.reason ?? refusal.message });

function nameProblems(name: string, workspaces: ReturnType<NewFolderDeps['workspaces']>): NewWorkspaceProblem[] {
  if (!isNamed(name)) return [{ code: 'name_format' }];
  return workspaces.some((w) => w.name === name) ? [{ code: 'name_used' }] : [];
}

async function locate(deps: NewFolderDeps, place: NewWorkspacePlace): Promise<Located> {
  const problems = nameProblems(place.name, deps.workspaces());
  const { machine: id, path, problem } = placeOf(place.parent, place.machine, await deps.facts());
  if (problem) return { problems: [...problems, { code: 'place', problem }], isReachable: false };
  const machine = deps.machineFor({ machine: id });
  if (!isHome(path) && !machine.paths.isAbsolute(path)) return { problems: [...problems, { code: 'relative' }], isReachable: false };
  const refusal = await deps.refusalOf(id);
  const spot = { id, machine, parent: path };
  return refusal === undefined ? { problems, spot, isReachable: true } : { problems: [...problems, machineProblem(refusal)], spot, isReachable: false };
}

const underHome = (machine: Machine, path: string): string => (isHome(path) ? machine.paths.join(machine.info().homedir, path.slice(HOME.length)) : path);

// info() answers for a distro only after one call of it did
async function homeRead(machine: Machine, path: string): Promise<string | undefined> {
  if (!isHome(path)) return path;
  try {
    await machine.fs.stat('/');
  } catch (err) {
    if (isUnavailable(err)) return undefined;
  }
  return underHome(machine, path);
}

// The local machine's fs rejects with node's own errors, a distro's with a MachineError: both carry the code
const codeOf = (err: unknown): unknown => (err as { code?: unknown }).code;

type FolderState = { isExisting: boolean; problem?: 'not_empty' | 'denied' };
async function folderState({ fs }: Machine, path: string): Promise<FolderState> {
  try {
    if (!(await fs.stat(path)).isDirectory()) return { isExisting: false, problem: 'not_empty' };
    return (await fs.readdir(path)).length === 0 ? { isExisting: true } : { isExisting: false, problem: 'not_empty' };
  } catch (err) {
    const code = codeOf(err);
    if (code === 'ENOENT') return { isExisting: false };
    if (code === 'ENOTDIR') return { isExisting: false, problem: 'not_empty' }; // a file where a parent folder would be
    if (DENIED.has(code)) return { isExisting: false, problem: 'denied' };
    throw err;
  }
}

// Whether git answers this at `folder`: any failure but the machine's own is a no
async function gitSays(machine: Machine, folder: string, ...args: string[]): Promise<boolean> {
  try {
    return (await machine.exec('git', ['-C', folder, ...args], { timeout: GIT_LIMIT_MS })).stdout.trim() !== '';
  } catch (err) {
    if (isUnavailable(err)) throw err;
    return false;
  }
}

async function hasIdentity(machine: Machine, folder: string): Promise<boolean> {
  return (await gitSays(machine, folder, 'config', '--get', 'user.name')) && (await gitSays(machine, folder, 'config', '--get', 'user.email'));
}

// Asked at the home, never the daemon's own folder, whose repository may have an identity of its own
async function gitProblem(machine: Machine): Promise<NewWorkspaceProblem[]> {
  const { homedir } = machine.info();
  if (!(await gitSays(machine, homedir, '--version'))) return [{ code: 'no_git' }];
  if (await hasIdentity(machine, homedir)) return [];
  // an includeIf may name it by the final folder, which is not there yet: step 1 decides
  return (await gitSays(machine, homedir, 'config', '--get-regexp', '^includeif\\.')) ? [] : [{ code: 'no_identity' }];
}

interface Survey { path?: string; used: NewWorkspaceProblem[] }
// What is known with no call to the machine. A name that cannot be one names no folder either
function surveyOf(deps: NewFolderDeps, { id, machine }: Spot, parent: string, name: string): Survey {
  if (!isNamed(name)) return { used: [] };
  const path = machine.paths.join(parent, name);
  const workspace = deps.workspaces().find((w) => w.machine === id && samePath(w.path, path, machine.paths));
  return { path, used: workspace === undefined ? [] : [{ code: 'folder_used', workspace: workspace.name }] };
}

async function diskOf(machine: Machine, { path, used }: Survey): Promise<Pick<NewWorkspaceCheck, 'isExistingFolder' | 'problems'>> {
  const folder: FolderState = path === undefined || used.length > 0 ? { isExisting: false } : await folderState(machine, path);
  await machine.fs.stat('/').catch((err: unknown) => { if (isUnavailable(err)) throw err; }); // info() below needs one answered call
  return { isExistingFolder: folder.isExisting, problems: [...(folder.problem === undefined ? [] : [{ code: folder.problem }]), ...(await gitProblem(machine))] };
}

/** GET /new-workspace/check: every problem that can be read now. A distro with no Node yet is no problem, since creating brings it, and its
 *  disk is left unsaid. */
export async function checkFolder(deps: NewFolderDeps, place: NewWorkspacePlace): Promise<NewWorkspaceCheck> {
  const { problems, spot, isReachable } = await locate(deps, place);
  if (spot === undefined) return { isExistingFolder: false, problems };
  const { id, machine } = spot;
  if (!isReachable) return { machine: id, isExistingFolder: false, problems };
  const parent = await homeRead(machine, spot.parent);
  if (parent === undefined) return { machine: id, isExistingFolder: false, problems };
  const survey = surveyOf(deps, spot, parent, place.name);
  const known = { ...(survey.path === undefined ? {} : { path: survey.path }), machine: id, isExistingFolder: false, problems: [...problems, ...survey.used] };
  try {
    const disk = await diskOf(machine, survey);
    return { ...known, isExistingFolder: disk.isExistingFolder, problems: [...known.problems, ...disk.problems] };
  } catch (err) {
    if (isUnavailable(err)) return known;
    throw err;
  }
}

// main, the README and the commit. A failure takes back the .git and the README made here, and nothing else: the folder was empty
async function firstCommit(machine: Machine, path: string): Promise<'done' | 'no_identity' | 'not_empty'> {
  const { fs, paths } = machine;
  const exec: Exec = (file, args, opts) => machine.exec(file, args, { ...opts, timeout: GIT_LIMIT_MS });
  const git = (...args: string[]): Promise<string> => gitOrWords(path, args, exec);
  if ((await fs.readdir(path)).length > 0) return 'not_empty'; // git was asked a few things since the check: what came meanwhile is not ours to undo
  let hasReadme = false;
  const undo = async (): Promise<void> => {
    await fs.rm(paths.join(path, '.git'), { recursive: true, force: true, maxRetries: 3 });
    if (hasReadme) await fs.rm(paths.join(path, README), { force: true });
  };
  try {
    await git('init', '-b', NEW_WORKSPACE_BRANCH);
    if (!(await hasIdentity(machine, path))) {
      await undo();
      return 'no_identity';
    }
    await fs.writeFile(paths.join(path, README), '', { flag: 'wx' });
    hasReadme = true;
    await git('add', '--', README);
    await git('commit', '-m', 'Initial commit');
    return 'done';
  } catch (err) {
    await undo().catch(() => undefined); // the first failure is the one to tell
    throw err;
  }
}

async function make(deps: NewFolderDeps, spot: Spot, name: string): Promise<FolderAnswer> {
  const { id, machine } = spot;
  const home = await atHome({ machine: id, path: spot.parent }, deps.machineFor);
  if ('refusal' in home) return { problems: [machineProblem(home.refusal)] };
  const parent = underHome(machine, home.path);
  const refusal = await waitRefusal(machine, parent);
  if (refusal) return { problems: [machineProblem(refusal)] };
  const survey = surveyOf(deps, spot, parent, name);
  const { path = parent } = survey; // never the fallback: a name that is no name was refused before
  const problems = [...survey.used, ...(await diskOf(machine, survey)).problems];
  if (problems.length > 0) return { problems };
  try {
    await machine.fs.mkdir(path, { recursive: true });
    const made = await firstCommit(machine, path);
    return made === 'done' ? { path, machine: id } : { problems: [{ code: made }] };
  } catch (err) {
    if (isUnavailable(err)) throw err;
    if (DENIED.has(codeOf(err))) return { problems: [{ code: 'denied' }] };
    return { words: wordsOf(err).slice(0, WORDS_MAX) };
  }
}

// One folder at a time on each machine: two creations of the same one would both find it empty, and the loser's undo would take the winner's .git
const making = new Map<MachineId, Promise<unknown>>();
function inTurn<T>(id: MachineId, job: () => Promise<T>): Promise<T> {
  const turn = (making.get(id) ?? Promise.resolve()).then(job, job);
  making.set(id, turn);
  return turn;
}

/** Step 1. A stopped distro is refused, never woken; one with no Node is waited for. */
export async function createFolder(deps: NewFolderDeps, place: NewWorkspacePlace): Promise<FolderAnswer> {
  const { problems, spot } = await locate(deps, place);
  if (spot === undefined || problems.length > 0) return { problems };
  const release = deps.hold?.(spot.id);
  try {
    return await inTurn(spot.id, () => make(deps, spot, place.name));
  } finally {
    release?.();
  }
}
