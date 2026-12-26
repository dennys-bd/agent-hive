import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { agentDirs } from './agents/command.js';
import { createExec } from './exec-path.js';
import type { Exec } from './types.js';

export const GITHUB_HOST = 'github.com'; // the repository routes know no other host
export const NO_GH_TOKEN_MESSAGE = 'no GitHub token: run gh auth login';
const TOKEN_ARGS = ['auth', 'token', '--hostname', GITHUB_HOST];
const TOKEN_TIMEOUT_MS = 10_000;
const LOGIN_ARGS = ['api', 'user', '--hostname', GITHUB_HOST, '--jq', '.login'];
const DISTRO_TOKEN_MS = 60_000; // no hosts.yml of the distro is watched, so an account switched there is seen within a minute (#1329)
const MISSING = -1; // hosts.yml absent: a stat key no real mtime takes
// A header value holds visible ASCII only: fetch would otherwise reject it quoting the whole value, bearer included, into a log line
export const TOKEN_CHARS = /^[\x21-\x7e]+$/;
// Inherited credentials would make gh answer for another account than the login that stamps the rows (#180)
const INHERITED_TOKENS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN'];
const execFileAsync: Exec = createExec({ platform: process.platform, env: process.env, dirsFor: (name) => agentDirs(name, process.platform, process.env) });

/** gh as the credential only (#503): its github.com login and its token, held in memory once per daemon. */
export interface GhToken { login(): Promise<string>; token(): Promise<string>; invalidate(): void }
export interface GhTokenDeps { exec: Exec; env: NodeJS.ProcessEnv; stat(path: string): Promise<{ mtimeMs: number }>; readFile(path: string): Promise<string> }

/** cli: gh reads as its logged-in account on github.com; an undefined value removes the variable from gh's environment. */
export const cliEnv = (): NodeJS.ProcessEnv => ({ GH_HOST: GITHUB_HOST, ...Object.fromEntries(INHERITED_TOKENS.map((name) => [name, undefined])) });

/** The child's environment: the parent's, then `env` over it; a key set to undefined is removed, not passed on. */
export function childEnv(base: NodeJS.ProcessEnv, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries({ ...base, ...env }).filter(([, value]) => value !== undefined));
}

/** The Authorization value for `token`; a token fetch would refuse throws a message that never quotes it. */
export function bearer(token: string): string {
  if (!TOKEN_CHARS.test(token)) throw new Error('github: malformed token');
  return `Bearer ${token}`;
}

/** gh's own lookup (cli/go-gh, pkg/config): GH_CONFIG_DIR, else XDG_CONFIG_HOME/gh, else on win32 AppData's GitHub CLI (#1324), else ~/.config/gh. */
export function hostsPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const { join } = platform === 'win32' ? win32 : posix;
  if (env.GH_CONFIG_DIR) return join(env.GH_CONFIG_DIR, 'hosts.yml');
  if (platform === 'win32' && !env.XDG_CONFIG_HOME && env.APPDATA) return join(env.APPDATA, 'GitHub CLI', 'hosts.yml');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'gh', 'hosts.yml');
}

/** The github.com block's own `user:` line. The block's first indent is its key level, so the users map's nested names never match. */
export function loginFromHosts(text: string): string {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^github\.com:\s*$/.test(line));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.trim() !== '' && !/^\s/.test(line));
  const block = end < 0 ? rest : rest.slice(0, end);
  const indent = /^(\s+)\S/.exec(block.find((line) => line.trim() !== '') ?? '')?.[1];
  if (indent === undefined) return '';
  const user = block.find((line) => line.startsWith(`${indent}user:`) && !/^\s/.test(line.slice(indent.length)));
  return /^\s*user:\s*["']?([^"'\s#]+)["']?\s*(#.*)?$/.exec(user ?? '')?.[1] ?? '';
}

function checkedToken(stdout: string): string {
  const token = stdout.trim();
  if (!TOKEN_CHARS.test(token)) throw new Error(NO_GH_TOKEN_MESSAGE);
  return token;
}

/** One holder per daemon: login() is a stat per call and a read only when hosts.yml changed (a logout or a switch rewrites it, and drops
 * the token); token() runs gh once until invalidated. Memory only: the credential store is the api login's. */
export function createGhToken(given: Partial<GhTokenDeps> = {}): GhToken {
  const deps: GhTokenDeps = { exec: execFileAsync, env: process.env, stat: (path) => stat(path), readFile: (path) => readFile(path, 'utf8'), ...given };
  const path = hostsPath(deps.env, process.platform);
  let seen: number | undefined;
  let login: Promise<string> = Promise.resolve('');
  let held: Promise<string> | undefined;
  const invalidate = (): void => {
    held = undefined;
  };
  const readToken = async (): Promise<string> => {
    // gh's words may echo a request: only the instruction travels
    const { stdout } = await deps.exec('gh', TOKEN_ARGS, { env: childEnv(deps.env, cliEnv()), timeout: TOKEN_TIMEOUT_MS }).catch(() => ({ stdout: '' }));
    return checkedToken(stdout);
  };
  const readLogin = async (): Promise<string> => {
    const mtime = await deps.stat(path).then((s) => s.mtimeMs, () => MISSING);
    if (mtime !== seen) {
      seen = mtime;
      invalidate(); // the held token may be another account's now
      login = mtime === MISSING ? Promise.resolve('') : deps.readFile(path).then(loginFromHosts, () => {
        seen = undefined; // a failed read is retried on the next call, not cached until the file changes again
        return '';
      });
    }
    return login;
  };
  return {
    invalidate,
    login: readLogin,
    token: async () => {
      await readLogin(); // a stat: the poll and Settings never call login(), yet must not keep a switched-away account's token
      if (held !== undefined) return held;
      const reading = readToken();
      held = reading;
      reading.catch(() => {
        if (held === reading) held = undefined; // a failure is not held: the next request asks gh again
      });
      return reading;
    },
  };
}

// The machine lends the chosen account's GH_TOKEN to a gh call that names no env, and gh would answer it as the distro's own login (#1332).
// gh reads an empty variable as unset; the helper lays these over its env, so PATH and HOME stay
const OWN_LOGIN_ENV = { GH_TOKEN: '', GITHUB_TOKEN: '' };

/** A distro's gh as the credential (#1329), for a host with none: its token held for a minute, its login while the token stays the same.
 * Memory only. No path of the distro is read, so a moved GH_CONFIG_DIR works. exec is the machine's own, which lays an env over the distro's. */
export function createDistroGhToken({ exec, now = Date.now }: { exec: Exec; now?(): number }): GhToken {
  let held: { token: Promise<string>; at: number } | undefined;
  let named: { token: string; login: string } | undefined;
  // gh's words may echo a request or a path of the distro: a failure is an empty answer
  const answer = async (args: string[]): Promise<string> => (await exec('gh', args, { timeout: TOKEN_TIMEOUT_MS, env: OWN_LOGIN_ENV }).catch(() => ({ stdout: '' }))).stdout;
  const token = async (): Promise<string> => {
    if (held !== undefined && now() - held.at < DISTRO_TOKEN_MS) return held.token;
    const reading = { token: answer(TOKEN_ARGS).then(checkedToken), at: now() };
    held = reading;
    reading.token.catch(() => {
      if (held === reading) held = undefined; // a failure is not held, as the host's
    });
    return reading.token;
  };
  return {
    token,
    login: async () => {
      const current = await token().catch(() => '');
      if (current === '') return '';
      if (named?.token === current) return named.login;
      const login = (await answer(LOGIN_ARGS)).trim();
      if (login !== '') named = { token: current, login };
      return login;
    },
    invalidate: () => {
      held = undefined;
      named = undefined;
    },
  };
}
