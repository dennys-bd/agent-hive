// A new workspace's remote (#1400): who may own it, its creation through gh or glab, and the first push. Every call runs as the chosen
// account, whose environment is already in `exec`.
import { isUnavailable } from './machines.js';
import { type AccountCall, isMissingTool, toolOf } from './new-workspace-accounts.js';
import { WORDS_MAX } from './new-workspace-folder.js';
import { NEW_WORKSPACE_BRANCH, type NewRemote, type RemoteAccount, type RemoteFailure, type RemoteOwner } from './new-workspace-types.js';
import { GITHUB_HOST, remoteRepository } from './repo-host.js';
import { wordsOf } from './worktree-base.js';

const CALL_LIMIT_MS = 60_000;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500; // from here up nothing says whether the host did it: the answer is as good as lost
const STATUS = /\bHTTP (\d{3})\b/;
const NO_PERMISSION = new Set([401, 403, HTTP_NOT_FOUND]); // a host hides with 404 what the account may not see
const UNREACHABLE = /Could not resolve host|Failed to connect|Couldn't connect|Connection (?:timed out|refused|reset)|Operation timed out/i;

export interface RemoteCall extends AccountCall { gitlabHosts: readonly string[] }
export type RemoteTarget = Pick<NewRemote, 'account' | 'owner' | 'repository'>;
export type RemoteAnswer = { url: string } | { failure: RemoteFailure };
interface Found { private?: boolean; visibility?: string; empty_repo?: boolean; ssh_url?: string; ssh_url_to_repo?: string }

const isGithub = ({ host }: RemoteAccount): boolean => host === GITHUB_HOST;
const pageOf = ({ account, owner, repository }: RemoteTarget): string => `https://${account.host}/${owner}/${repository}`;
const encoded = ({ owner, repository }: RemoteTarget): string => encodeURIComponent(`${owner}/${repository}`);

async function api<T>({ exec }: RemoteCall, account: RemoteAccount, path: string, fields: string[] = []): Promise<T> {
  const at = isGithub(account) ? [] : ['--hostname', account.host];
  const { stdout } = await exec(toolOf(account), ['api', path, ...at, ...(fields.length === 0 ? [] : ['--method', 'POST', ...fields])], { timeout: CALL_LIMIT_MS });
  return JSON.parse(stdout) as T;
}

const statusOf = (err: unknown): number | undefined => {
  const status = STATUS.exec(wordsOf(err))?.[1];
  return status === undefined ? undefined : Number(status);
};

// What the user may read: no token, whether the account's own or one inside an address, and not a page of it
function shown({ secret }: RemoteCall, err: unknown): string {
  const words = wordsOf(err).replace(/\/\/[^@/\s]+@/g, '//***@');
  return (secret === undefined ? words : words.replaceAll(secret, '***')).slice(0, WORDS_MAX);
}

function failureOf(call: RemoteCall, err: unknown): RemoteFailure {
  if (isUnavailable(err)) throw err; // the machine's own refusal, not the host's
  const status = statusOf(err);
  if (status !== undefined && NO_PERMISSION.has(status)) return { code: 'permission' };
  const isLost = status === undefined ? !isMissingTool(err) : status >= HTTP_SERVER_ERROR;
  return isLost ? { code: 'silent' } : { code: 'refused', words: shown(call, err) };
}

/** The account itself, then what it can create in. */
export async function listOwners(call: RemoteCall, account: RemoteAccount): Promise<RemoteOwner[]> {
  const personal: RemoteOwner = { path: account.login, kind: 'personal' };
  if (isGithub(account)) {
    return [personal, ...(await api<{ login: string }[]>(call, account, 'user/orgs?per_page=100')).map(({ login }) => ({ path: login, kind: 'organization' as const }))];
  }
  const groups = await api<{ full_path: string }[]>(call, account, 'groups?min_access_level=30&per_page=100');
  return [personal, ...groups.map(({ full_path: path }) => ({ path, kind: path.includes('/') ? 'subgroup' as const : 'group' as const }))];
}

const visibilityOf = (isPrivate: boolean): string => (isPrivate ? 'private' : 'public'); // GitLab's words

/** The machine's own login may have changed since the dialog read it: a call would then act as somebody else. A stored one goes by its token. */
export async function loginFailure(call: RemoteCall, account: RemoteAccount): Promise<RemoteFailure | undefined> {
  if (account.from === 'hive') return undefined;
  try {
    const { login, username } = await api<{ login?: string; username?: string }>(call, account, 'user');
    return (login ?? username)?.toLowerCase() === account.login.toLowerCase() ? undefined : { code: 'account_gone' };
  } catch (err) {
    return failureOf(call, err);
  }
}

async function lookUp(call: RemoteCall, target: RemoteTarget): Promise<Found | undefined> {
  const { account, owner, repository } = target;
  try {
    return await api<Found>(call, account, isGithub(account) ? `repos/${owner}/${repository}` : `projects/${encoded(target)}`);
  } catch (err) {
    if (statusOf(err) === HTTP_NOT_FOUND) return undefined;
    throw err;
  }
}

export const isTaken = async (call: RemoteCall, target: RemoteTarget): Promise<boolean> => (await lookUp(call, target)) !== undefined;

// Whether a repository that is there can be the one a lost answer made: empty, and as visible as asked, so a retry that turned to private
// never pushes to a public one
async function isOurs(call: RemoteCall, { account, owner, repository, isPrivate }: NewRemote, found: Found): Promise<boolean> {
  if (!isGithub(account)) return found.empty_repo === true && found.visibility === visibilityOf(isPrivate);
  if (found.private !== isPrivate) return false;
  return (await api<unknown[]>(call, account, `repos/${owner}/${repository}/branches?per_page=1`)).length === 0;
}

async function create(call: RemoteCall, { account, owner, repository, isPrivate }: NewRemote): Promise<void> {
  const isOwn = owner === account.login;
  if (isGithub(account)) {
    await api(call, account, isOwn ? 'user/repos' : `orgs/${owner}/repos`, ['-f', `name=${repository}`, '-F', `private=${isPrivate}`]);
    return;
  }
  const namespace = isOwn ? [] : ['-F', `namespace_id=${(await api<{ id: number }>(call, account, `groups/${encodeURIComponent(owner)}`)).id}`];
  await api(call, account, 'projects', ['-f', `name=${repository}`, '-f', `path=${repository}`, '-f', `visibility=${visibilityOf(isPrivate)}`, ...namespace]);
}

// A creation that failed may have worked: the host is asked again, unless it said the account may not
async function settle(call: RemoteCall, remote: NewRemote, err: unknown): Promise<RemoteAnswer> {
  const failure = failureOf(call, err);
  if (failure.code === 'permission') return { failure };
  const found = await lookUp(call, remote).catch(() => undefined);
  if (found === undefined) return { failure };
  if (failure.code !== 'silent') return { failure: { code: 'taken' } };
  return (await isOurs(call, remote, found).catch(() => false)) ? { url: pageOf(remote) } : { failure };
}

/** Step 3. canAdopt: the last try for this same repository got no answer, so an empty one that is there, as visible as asked, is that try's. */
export async function createRemote(call: RemoteCall, remote: NewRemote, canAdopt: boolean): Promise<RemoteAnswer> {
  try {
    const found = await lookUp(call, remote);
    if (found !== undefined) return canAdopt && (await isOurs(call, remote, found)) ? { url: pageOf(remote) } : { failure: { code: 'taken' } };
  } catch (err) {
    return { failure: failureOf(call, err) };
  }
  try {
    await create(call, remote);
    return { url: pageOf(remote) };
  } catch (err) {
    return settle(call, remote, err);
  }
}

// Git runs a helper that starts with ! through its own shell. These are constants and no value of the user reaches them; the Hive itself
// starts git with an argv array, so neither is one of the shell strings CLAUDE.md lists.
const helperOf = (account: RemoteAccount): string => (isGithub(account) ? '!gh auth git-credential' : '!glab auth git-credential');

/** What makes one push go over HTTPS as the chosen account, with nothing left in .git/config: the empty helper drops the user's own, pushurl
 *  leaves origin's address alone, and the insteadOf of the whole address beats a user's shorter rule to SSH. */
export function pushOptions(target: RemoteTarget): string[] {
  const url = `${pageOf(target)}.git`;
  return ['credential.helper=', `credential.helper=${helperOf(target.account)}`, `remote.origin.pushurl=${url}`, `url.${url}.insteadOf=${url}`].flatMap((option) => ['-c', option]);
}

// The address the user's login would clone with. SSH only when the host gives one that reads as this same repository
async function originOf(call: RemoteCall, target: RemoteTarget): Promise<string> {
  const { account, owner, repository } = target;
  const https = `${pageOf(target)}.git`;
  const protocol = await call.exec(toolOf(account), ['config', 'get', 'git_protocol', '--host', account.host], { timeout: CALL_LIMIT_MS }).then(({ stdout }) => stdout.trim(), () => '');
  if (protocol !== 'ssh') return https;
  const found = await lookUp(call, target).catch(() => undefined);
  const ssh = found?.ssh_url ?? found?.ssh_url_to_repo;
  const read = ssh === undefined ? undefined : remoteRepository(ssh, call.gitlabHosts);
  return ssh !== undefined && read?.host === account.host && read.repository === `${owner}/${repository}` ? ssh : https;
}

function pushFailure(call: RemoteCall, err: unknown): RemoteFailure {
  if (isUnavailable(err)) throw err;
  const isLost = (err as { killed?: boolean }).killed === true || UNREACHABLE.test(wordsOf(err));
  return isLost ? { code: 'silent' } : { code: 'refused', words: shown(call, err) };
}

const OTHER_ORIGIN = 'origin already points at another repository';

/** Step 4: origin, then the push. Pushing a commit that is already there succeeds, so a retry is safe. An origin that
 *  is another repository's is not this creation's to change. */
export async function pushFirst(call: RemoteCall, target: RemoteTarget, path: string): Promise<RemoteAnswer> {
  const git = (...args: string[]): Promise<{ stdout: string }> =>
    // GIT_ASKPASS empty: with no answer from the helper, git would ask the user's askpass program, which may hold another account
    call.exec('git', ['-C', path, ...args], { timeout: CALL_LIMIT_MS, env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' } });
  try {
    const saved = await git('config', '--get', 'remote.origin.url').then(({ stdout }) => stdout.trim() || undefined, () => undefined);
    const read = saved === undefined ? undefined : remoteRepository(saved, call.gitlabHosts);
    if (saved !== undefined && (read?.host !== target.account.host || read.repository !== `${target.owner}/${target.repository}`)) return { failure: { code: 'refused', words: OTHER_ORIGIN } };
    await git('remote', saved === undefined ? 'add' : 'set-url', 'origin', await originOf(call, target));
    await git(...pushOptions(target), 'push', '-u', 'origin', NEW_WORKSPACE_BRANCH);
    return { url: pageOf(target) };
  } catch (err) {
    return { failure: pushFailure(call, err) };
  }
}
