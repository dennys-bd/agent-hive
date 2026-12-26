// An account's login in a distro (#1335): claude setup-token in a pty of the daemon's own over wsl.exe, which keeps no scrollback, and gh
// auth login through the helper. Each has one folder under the Hive's in the distro, which goes with it; the token goes to the host alone.
import { randomUUID } from 'node:crypto';
import { distroDirs } from '../agents.js';
import { type ClaudeLoginPlace, SETUP_TOKEN_ARGS, SETUP_TOKEN_COLS, SETUP_TOKEN_ROWS } from '../claude-account.js';
import { GH_LOGIN_ARGS, GH_TOKEN_ARGS, GH_TOKEN_TIMEOUT_MS, type GhLoginPlace } from '../github-login-gh.js';
import { GITHUB_HOST } from '../github-token.js';
import type { Logger } from '../log.js';
import type { Machine } from '../machine.js';
import { isUnavailable } from '../machines.js';
import type { SpawnPty } from '../pty-host.js';
import { WSL_MACHINE_PREFIX } from '../types.js';
import { loginsDir } from './distro-home.js';
import { type WslDeps, wslArgv, wslEnv } from './wsl-exe.js';

export interface DistroLoginDeps {
  machine: Machine; // the distro's, which has answered once: before that info() throws
  wsl: WslDeps;
  spawnPty: SpawnPty; // the daemon's node-pty, never the pty host
  hostEnv: NodeJS.ProcessEnv; // what wsl.exe itself starts with; only the names in WSLENV cross
  hostCwd: string;
  isStopped(): Promise<boolean>; // whether the distro stopped since: a call on it would wake it
  log: Pick<Logger, 'warn'>;
}

const PRIVATE = 0o700;
const LINK_MAX_BYTES = 8 * 1024;
const LINK = /^https:\/\/\S+$/;
const OPENER = 'open-link';
// claude runs $BROWSER with the link that comes back to its own localhost, so approving there ends the login. The one it prints ends in a
// code to paste. Renamed into place, so half a link is never read
export const OPENER_SCRIPT = '#!/bin/sh\nprintf \'%s\' "$1" > "$0.tmp" && mv "$0.tmp" "$0.url"\n';
// Empty, not absent: the helper lays a call's env over its own, which the user's login shell made. An empty GH_TOKEN also keeps the chosen
// account's from being lent (#1345); GH_DEBUG would put gh's HTTP traffic in the output the add reads
const NO_TOKENS = { GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '', GH_DEBUG: '', DEBUG: '' };

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
// The folders the pick looked in, so a shim of Windows never runs
const pathIn = (machine: Machine): string => distroDirs(machine.info().path, machine.info().homedir).join(':');

interface LoginFolder { dir: string; make(): Promise<void>; remove(): Promise<void> }
// A name of its own per login: gh and claude can be added at once, and a late removal never lands on the next one
function loginFolder({ machine, isStopped }: DistroLoginDeps): LoginFolder {
  const dir = machine.paths.join(loginsDir(machine), randomUUID());
  return {
    dir,
    make: async () => {
      await machine.fs.mkdir(dir, { recursive: true, mode: PRIVATE });
      await machine.fs.chmod(dir, PRIVATE); // whatever the umask
    },
    remove: async () => {
      if (!(await isStopped())) await machine.fs.rm(dir, { recursive: true, force: true }); // else prepareDistroHome removes it
    },
  };
}

export function distroGhPlace(deps: DistroLoginDeps): GhLoginPlace {
  const { machine } = deps;
  const folder = loginFolder(deps);
  const env = { PATH: pathIn(machine), GH_HOST: GITHUB_HOST, GH_CONFIG_DIR: folder.dir, ...NO_TOKENS };
  return {
    machine: machine.id,
    makeDir: folder.make,
    removeDir: folder.remove,
    spawn: () => {
      const child = machine.process('gh', [...GH_LOGIN_ARGS], { cwd: machine.info().homedir, env });
      child.stdin.on('error', () => undefined); // a gh that is gone already: its own end says so
      child.stdin.end(); // with no terminal and no input gh asks nothing (#960)
      return child;
    },
    token: async () => (await machine.exec('gh', [...GH_TOKEN_ARGS], { env, timeout: GH_TOKEN_TIMEOUT_MS })).stdout,
  };
}

// Undefined until it is there. Anything but one https URL is no link: it lands in the page's href
async function readLink(machine: Machine, file: string): Promise<string | undefined> {
  const text = await machine.fs.readFile(file, { maxBytes: LINK_MAX_BYTES, encoding: 'utf8' }).catch((err: unknown) => {
    if (isUnavailable(err)) throw err;
    return '';
  });
  return LINK.test(text) ? text : undefined;
}

export function distroClaudePlace(deps: DistroLoginDeps): ClaudeLoginPlace {
  const { machine, wsl, spawnPty, hostEnv, hostCwd, log } = deps;
  const folder = loginFolder(deps);
  const opener = machine.paths.join(folder.dir, OPENER);
  const distro = machine.id.slice(WSL_MACHINE_PREFIX.length);
  return {
    machine: machine.id,
    prepare: async () => {
      await folder.make();
      await machine.fs.writeFile(opener, OPENER_SCRIPT, { mode: PRIVATE, flag: 'wx' });
    },
    spawn: () => {
      // the bare name: agentCommand would resolve this computer's. PATH rides env's argv, since WSLENV would put Windows' over it
      const { file, args } = wslArgv(wsl.command, distro, ['env', `PATH=${pathIn(machine)}`, 'claude', ...SETUP_TOKEN_ARGS], machine.info().homedir);
      const env = wslEnv({ BROWSER: opener, TERM: 'xterm-256color' }, hostEnv);
      return spawnPty(file, args, { cwd: hostCwd, env, cols: SETUP_TOKEN_COLS, rows: SETUP_TOKEN_ROWS });
    },
    link: () => readLink(machine, `${opener}.url`),
    clear: () => folder.remove().catch((err: unknown) => log.warn(`claude account add: its folder on ${machine.id} not removed: ${errorMessage(err)}`)),
  };
}
