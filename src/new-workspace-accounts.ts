// The accounts a new workspace's remote can be created with (#1400), and the environment that makes gh, glab and git act as the chosen one,
// never as the account selected in Settings.
import { githubLoginsStored, gitlabCredential, readCredentials } from './credentials.js';
import { childEnv, type GhToken } from './github-token.js';
import { GITLAB_ENV_NAMES } from './gitlab/account-env.js';
import type { Machine } from './machine.js';
import type { RemoteAccount, RemoteAccounts, RemoteTool } from './new-workspace-types.js';
import { GITHUB_HOST, GITLAB_HOST, hostKind } from './repo-host.js';
import { type Exec, LOCAL_MACHINE, type MachineId } from './types.js';
import { wordsOf } from './worktree-base.js';

const READ_LIMIT_MS = 10_000;
const SIGNED_OUT = /\b401\b|glab auth login/i;
const TOKEN_NAMES = ['GH_TOKEN', 'GITHUB_TOKEN', ...GITLAB_ENV_NAMES];

export interface RemoteAccountDeps {
  tokenOf(login: string): Promise<string>; // a stored GitHub login's; it rejects when the login is gone
  ghOf(machine: MachineId): GhToken; // gh's own login there
  gitlabHosts(): readonly string[]; // the live config's
  credentialsEnv?: NodeJS.ProcessEnv; // the store's folder; the process's by default
  env?: NodeJS.ProcessEnv; // the daemon's own, for a call on this machine
}

/** The chosen account is no longer in the store. */
export class AccountGoneError extends Error {}

export const toolOf = ({ host }: { host: string }): RemoteTool => (host === GITHUB_HOST ? 'gh' : 'glab');

/** The tool is not on the machine: spawn's ENOENT, or the lookup's own words on Windows (exec-path.ts). */
export function isMissingTool(err: unknown): boolean {
  const { code, message } = err as { code?: unknown; message?: string };
  return code === 'ENOENT' || /\bwas not found$/.test(message ?? '');
}

// Every name a tool could read another account from is cleared, then the chosen account's are set
function namesOf({ host }: RemoteAccount, token: string | undefined): NodeJS.ProcessEnv {
  const cleared: NodeJS.ProcessEnv = Object.fromEntries(TOKEN_NAMES.map((name) => [name, undefined]));
  return host === GITHUB_HOST ? { ...cleared, GH_HOST: GITHUB_HOST, GH_TOKEN: token } : { ...cleared, GITLAB_HOST: host, GITLAB_TOKEN: token };
}

/** The environment of every gh, glab and git call for `account`. A distro gets these names alone, a cleared one empty: a GH_TOKEN left out
 *  would be lent the selected account's (wsl-machine.ts), and this machine's environment is never sent there. */
export function remoteEnv(account: RemoteAccount, token: string | undefined, machine: MachineId, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const names = namesOf(account, token);
  if (machine === LOCAL_MACHINE) return childEnv(base, names);
  return Object.fromEntries(Object.entries(names).map(([name, value]) => [name, value ?? '']));
}

/** exec: the machine's, as the account. secret: its token, to cut out of any text shown. */
export interface AccountCall { exec: Exec; secret?: string }

async function storedToken(deps: RemoteAccountDeps, { host, login }: RemoteAccount): Promise<string> {
  if (host === GITHUB_HOST) return deps.tokenOf(login).catch(() => { throw new AccountGoneError(); });
  const credential = await gitlabCredential(host, deps.credentialsEnv);
  if (credential?.username !== login) throw new AccountGoneError(); // gone, or another login's now
  return credential.token;
}

export async function accountCall(deps: RemoteAccountDeps, account: RemoteAccount, machine: Machine): Promise<AccountCall> {
  const secret = account.from === 'hive' ? await storedToken(deps, account) : undefined;
  const env = remoteEnv(account, secret, machine.id, deps.env);
  const exec: Exec = (file, args, opts) => machine.exec(file, args, { ...opts, env: { ...env, ...opts?.env } });
  return { exec, ...(secret === undefined ? {} : { secret }) };
}

interface ToolRead { state: 'read' | 'missing' | 'unread'; accounts: RemoteAccount[] }
const failedRead = (err: unknown): ToolRead => ({ state: isMissingTool(err) ? 'missing' : 'unread', accounts: [] });

async function readGh(deps: RemoteAccountDeps, machine: Machine): Promise<ToolRead> {
  try {
    await machine.exec('gh', ['--version'], { timeout: READ_LIMIT_MS }); // login() answers '' for a gh that is not there too
    const login = await deps.ghOf(machine.id).login();
    return { state: 'read', accounts: login === '' ? [] : [{ host: GITHUB_HOST, login, from: 'machine' }] };
  } catch (err) {
    return failedRead(err);
  }
}

async function readGlabHost(deps: RemoteAccountDeps, machine: Machine, host: string): Promise<ToolRead> {
  try {
    const { exec } = await accountCall(deps, { host, login: '', from: 'machine' }, machine);
    const { username } = JSON.parse((await exec('glab', ['api', 'user', '--hostname', host], { timeout: READ_LIMIT_MS })).stdout) as { username?: unknown };
    return typeof username === 'string' ? { state: 'read', accounts: [{ host, login: username, from: 'machine' }] } : { state: 'unread', accounts: [] };
  } catch (err) {
    return !isMissingTool(err) && SIGNED_OUT.test(wordsOf(err)) ? { state: 'read', accounts: [] } : failedRead(err);
  }
}

async function readGlab(deps: RemoteAccountDeps, machine: Machine): Promise<ToolRead> {
  const hosts = [...new Set([GITLAB_HOST, ...deps.gitlabHosts()])];
  const reads = await Promise.all(hosts.map((host) => readGlabHost(deps, machine, host)));
  const state = (['missing', 'unread'] as const).find((each) => reads.some((read) => read.state === each)) ?? 'read';
  return { state, accounts: reads.flatMap((read) => read.accounts) };
}

async function storedAccounts(deps: RemoteAccountDeps): Promise<RemoteAccount[]> {
  const hosts = deps.gitlabHosts();
  const [logins, { gitlab = {} }] = await Promise.all([githubLoginsStored(deps.credentialsEnv), readCredentials(deps.credentialsEnv)]);
  return [
    ...logins.map((login) => ({ host: GITHUB_HOST, login, from: 'hive' as const })),
    ...Object.entries(gitlab).filter(([host]) => hostKind(host, hosts) === 'gitlab').map(([host, { username }]) => ({ host, login: username, from: 'hive' as const })),
  ];
}

const keyOf = ({ host, login }: RemoteAccount): string => `${host}/${login}`.toLowerCase();

/** The Hive's accounts, then the machine's own logins. isReachable false: a stopped distro, which is not called. */
export async function listAccounts(deps: RemoteAccountDeps, machine: Machine, isReachable: boolean): Promise<RemoteAccounts> {
  const unread: ToolRead = { state: 'unread', accounts: [] };
  const [stored, gh, glab] = await Promise.all([storedAccounts(deps), isReachable ? readGh(deps, machine) : unread, isReachable ? readGlab(deps, machine) : unread]);
  const known = new Set(stored.map(keyOf));
  const reads = [['gh', gh], ['glab', glab]] as const;
  const inState = (state: ToolRead['state']): RemoteTool[] => reads.filter(([, read]) => read.state === state).map(([tool]) => tool);
  return { accounts: [...stored, ...[...gh.accounts, ...glab.accounts].filter((account) => !known.has(keyOf(account)))], missing: inState('missing'), unread: inState('unread') };
}
