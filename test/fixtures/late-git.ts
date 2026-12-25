import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDaemonSecret } from '../../src/daemon-files.js';
import { bootHive, type BootOptions } from '../../src/hive.js';
import { createFindShell, type FindShell } from '../../src/posix-shell.js';
import { SECRET_HEADER } from '../../src/secret.js';
import { combConfig, LOCAL_STAGES, tempHive } from '../fakes.js';
import type { AfterHost } from '../temp-dir.js';
import { fixedDetected } from './detected.js';

// #1319: a Windows whose Git for Windows appears while the Hive runs, on any OS
export const GIT_SH = 'C:\\Program Files\\Git\\bin\\sh.exe';
export interface LateGit { findShell: FindShell; install(): void }
export function lateGit(): LateGit {
  let isInstalled = false;
  const findShell = createFindShell('win32', {
    gitExecPath: () => (isInstalled ? 'C:/Program Files/Git/mingw64/libexec/git-core' : undefined), exists: (path) => path === GIT_SH,
  });
  return { findShell, install: () => { isInstalled = true; } };
}

/** The files a home gets only with a shell, for a config with the command semaphore below. */
export const SHELL_FILES = ['bin/claude', 'bin/codex', 'bin/copilot', 'command-shims/pnpm', 'shell/pwsh/profile.ps1'];
const SEMAPHORE = {
  commandSemaphores: [{ name: 'memory', limit: 1, reservation: '1m' }],
  commands: [{ name: 'test', impls: [{ workspace: null, command: 'pnpm test', semaphore: 'memory' }], menu: true, env: {} }],
};

export interface LateGitHive { home: string; call(method: string, path: string, body?: unknown): Promise<Response> }

/** The real boot over `git`, which finds no agent and no tool: nothing here runs a CLI of the developer's. */
export async function bootLateGit(t: AfterHost, git: LateGit, options: BootOptions = {}): Promise<LateGitHive> {
  const { home, repo } = await tempHive(t);
  await writeFile(join(home, 'hive.config.json'), JSON.stringify(combConfig({ stages: LOCAL_STAGES, path: repo, maxConcurrent: 0, ...SEMAPHORE })));
  const hive = await bootHive(home, { findShell: git.findShell, detected: fixedDetected([]), ...options });
  t.after(() => hive.server.close());
  const headers = { [SECRET_HEADER]: readDaemonSecret(home) ?? '', 'content-type': 'application/json', 'x-hive-ui': '1' };
  return {
    home,
    call: (method, path, body) => fetch(`http://127.0.0.1:${hive.port}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  };
}
