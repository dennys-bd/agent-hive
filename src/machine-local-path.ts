// The daemon's PATH on win32, read again from the registry (#1337): an installer writes a new folder there only, and Windows never changes the
// env of a process that already runs. Folders are appended and none is removed, so what the launch added stays.
import { win32 } from 'node:path';
import { envValue } from './exec-path.js';
import type { Logger } from './log.js';
import { powerShell } from './platform-commands.js';
import type { Exec } from './types.js';

const READ_TIMEOUT_MS = 10_000; // the boot waits on it
// GetEnvironmentVariable expands %VAR%; Base64 of UTF-8 keeps an accented profile name whole through the console's code page. No cmdlet: a
// cold 5.1 would load a module for it (#970)
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "foreach ($scope in 'Machine', 'User') {",
  "  $value = [string][Environment]::GetEnvironmentVariable('Path', $scope)",
  "  [Console]::Out.WriteLine('path:' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($value)))",
  '}',
];
const VALUE = /^path:([A-Za-z0-9+/]*={0,2})$/;
const SCOPES = 2;

export interface PathRefreshDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv; // edited in place: every exec and pty of the daemon reads this object
  exec: Exec;
  log: Pick<Logger, 'error'>;
}

const unquoted = (folder: string): string => folder.replaceAll('"', '').trim();
// How two folders are compared: Windows ignores case, quotes and a trailing separator
const keyOf = (folder: string): string => unquoted(folder).replace(/[\\/]+$/, '').toLowerCase();

/** `current` with the registry's folders it does not have, in their order. A relative one is skipped: it would resolve against the working
 *  directory, which a repository can choose. */
export function mergePath(current: string, registry: readonly string[]): string {
  const known = new Set(current.split(';').map(keyOf));
  const missing = registry.flatMap((list) => list.split(';')).filter((folder) => {
    if (!win32.isAbsolute(unquoted(folder)) || known.has(keyOf(folder))) return false;
    known.add(keyOf(folder));
    return true;
  });
  return [...(current === '' ? [] : [current]), ...missing].join(';');
}

// The two values, Machine then User; a cut or foreign answer throws, so half a PATH is never merged
function parseValues(stdout: string): string[] {
  const values = stdout.split(/\r?\n/).flatMap((text) => {
    const match = VALUE.exec(text);
    return match === null ? [] : [Buffer.from(match[1] ?? '', 'base64').toString('utf8')];
  });
  if (values.length !== SCOPES) throw new Error('PowerShell answered no PATH');
  return values;
}

/** Appends to `env`'s PATH what the registry has and it does not. Off win32 it does nothing. Never rejects: a failed read is one log line and
 *  the PATH as it was. */
export async function refreshPath({ platform, env, exec, log }: PathRefreshDeps): Promise<void> {
  if (platform !== 'win32') return;
  try {
    const [file, args] = powerShell(SCRIPT);
    const { stdout } = await exec(file, [...args], { timeout: READ_TIMEOUT_MS });
    // the key the env already has: a plain copy may hold Path, and a second PATH leaves a winner Windows does not define
    const key = Object.keys(env).filter((name) => name.toUpperCase() === 'PATH').at(-1) ?? 'PATH';
    env[key] = mergePath(envValue(env, 'PATH') ?? '', parseValues(stdout));
  } catch (err) {
    // never the message: Node's holds the whole command line
    log.error(`path: the registry's PATH was not read (${err instanceof Error ? err.name : 'unknown error'})`);
  }
}
