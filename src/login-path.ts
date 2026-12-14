import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix } from 'node:path';

// An app opened from Finder or a desktop menu gets the bare system PATH (#1163), so the login shell's own PATH is read once at start.
export interface LoginPath {
  path: string;
  fallback?: string; // the one-line reason the fallback applied
}

export interface LoginPathDeps {
  env: { SHELL?: string; PATH?: string };
  run: (shell: string, script: string) => Promise<{ code: number | null; stdout: string }>;
  exists: (path: string) => boolean;
  home: string;
  timeoutMs?: number;
}

export const LOGIN_PATH_TIMEOUT_MS = 5000;
const BEGIN = '__HIVE_PATH_BEGIN__';
const END = '__HIVE_PATH_END__';
// the same text in POSIX shells and fish
export const SCRIPT = `echo ${BEGIN}; printenv PATH; echo ${END}`;
const SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh', 'mksh', 'fish']);
const BREW_DIRS = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'];

const entries = (path: string | undefined): string[] => (path ?? '').split(':').filter((entry) => entry !== '');
const unique = (list: string[]): string[] => [...new Set(list)];

function fallbackPath(deps: LoginPathDeps, reason: string): LoginPath {
  const extra = [...BREW_DIRS, posix.join(deps.home, '.local/bin'), posix.join(deps.home, '.cargo/bin')].filter((dir) => deps.exists(dir));
  return { path: unique([...entries(deps.env.PATH), ...extra]).join(':'), fallback: reason };
}

// Settles by itself at the timeout: a background job from an rc file can hold stdout open, and the child's close would never come.
function runWithTimeout(deps: LoginPathDeps, shell: string): Promise<{ code: number | null; stdout: string } | 'timeout'> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve('timeout'), deps.timeoutMs ?? LOGIN_PATH_TIMEOUT_MS);
    deps.run(shell, SCRIPT).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export async function resolveLoginPath(platform: NodeJS.Platform, deps: LoginPathDeps): Promise<LoginPath | undefined> {
  if (platform === 'win32') return undefined;
  const shell = deps.env.SHELL;
  if (shell === undefined || !posix.isAbsolute(shell)) return fallbackPath(deps, 'SHELL is unset or not absolute');
  const name = posix.basename(shell);
  if (!SHELLS.has(name)) return fallbackPath(deps, `unsupported shell ${name}`);
  let result: Awaited<ReturnType<typeof runWithTimeout>>;
  try {
    result = await runWithTimeout(deps, shell);
  } catch (err) {
    return fallbackPath(deps, `login shell failed: ${err instanceof Error ? err.message.split('\n')[0] : 'unknown error'}`);
  }
  if (result === 'timeout') return fallbackPath(deps, 'timeout');
  if (result.code !== 0) return fallbackPath(deps, `exit code ${result.code}`);
  const from = result.stdout.indexOf(`${BEGIN}\n`);
  const to = result.stdout.indexOf(END, from + 1);
  const login = from < 0 || to < 0 ? [] : entries(result.stdout.slice(from + BEGIN.length, to).trim());
  if (login.length === 0) return fallbackPath(deps, 'missing markers');
  return { path: unique([...login, ...entries(deps.env.PATH)]).join(':') };
}

// kill: the timer of resolveLoginPath settles the read, this only stops the child
const execRun: LoginPathDeps['run'] = (shell, script) =>
  new Promise((resolve, reject) => {
    const child = execFile(shell, ['-ilc', script], { encoding: 'utf8', timeout: LOGIN_PATH_TIMEOUT_MS, killSignal: 'SIGKILL' }, (err, stdout) => {
      if (err && typeof err.code !== 'number') reject(err);
      else resolve({ code: err ? (err.code as number) : 0, stdout });
    });
    child.stdin?.end();
  });

export const loginPath = (): Promise<LoginPath | undefined> =>
  resolveLoginPath(process.platform, { env: process.env, run: execRun, exists: existsSync, home: homedir() });
