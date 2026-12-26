// The real distro of the WSL lane (#948): its name, the machine over the server's own wsl.exe dependencies, and what every test of the lane
// reads back through that machine. Never through \\wsl$, which is no path of the machine (#869's spike, section 1).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { type ExecOptions, type Machine, MachineError, type RunSpec } from '../../src/machine.js';
import { createPtyHost } from '../../src/pty-host.js';
import { nodePtySpawn } from '../../src/pty-spawn.js';
import { helperBundle, lspMuxBundle } from '../../src/wsl/helper-install.js';
import { createHiveNodes, HIVE_NODE, type NodeStore } from '../../src/wsl/hive-node.js';
import { createWslMachine, type WslMachine, type WslMachineDeps } from '../../src/wsl/wsl-machine.js';
import { fakeMachine } from '../fake-machine.js';
import { SECRET } from '../secret-client.js';

const execFileBuffer = promisify(execFile); // as src/server.ts: wsl.exe's own messages are UTF-16LE, so its output is read as Buffers
const POLL_MS = 250;
export const CLOSED_PORT = 1; // nothing listens there: the relay's answer is a refusal, which only the relay test changes
const WSL_FOLDER = ['.config', 'agent-hive', 'wsl']; // the distro's Hive folder (#943): hooks.json, hive.secret, relay-port, prompts/

function laneDistro(): string {
  const name = process.env.HIVE_WSL_DISTRO ?? '';
  if (name === '') throw new Error('HIVE_WSL_DISTRO is empty: the lane runs through scripts/test-wsl.mjs');
  return name;
}

/** The distro the lane runs against: only HIVE_WSL_DISTRO names it (#948 decision 7). */
export const DISTRO = laneDistro();

export interface RealWsl {
  machine: WslMachine;
  freshDir(): Promise<string>; // a new folder under the distro user's home, removed after the test
  removeAfter(path: string): void; // a path the test made elsewhere in the distro, removed after it
  // a new machine in place of `machine`, its helper started by its first call: a helper repeats relayed calls to the Hive port it read at
  // its start, so one that started before the Hive under test listened would answer them against a closed port
  reopen(hivePort: () => number): WslMachine;
}

/** The Hive's Node of the lane (#1314): one fixed folder on the host, so a lane downloads the archive once. */
export const laneNodes = (t: TestContext): NodeStore => {
  const log = (line: string): void => t.diagnostic(line);
  const nodes = createHiveNodes({ home: join(tmpdir(), 'hive-wsl-lane'), pin: HIVE_NODE, onNode: () => undefined, log });
  t.after(() => nodes.close());
  return nodes;
};

/** wsl.exe and how it runs, the server's own (src/server.ts). */
export const LANE_WSL: Pick<WslMachineDeps, 'command' | 'run' | 'spawn' | 'env'> = {
  command: ['wsl.exe'], run: (file, args, opts) => execFileBuffer(file, args, opts), spawn: (file, args, opts) => spawn(file, args, opts), env: process.env,
};

// The rest is what a machine that runs no agent needs. The host only reads
// the helper bundle and the command shim's template, so the local machine over a fake exec is enough
function laneDeps(t: TestContext, hivePort: () => number): WslMachineDeps {
  return {
    ...LANE_WSL, helperFile: helperBundle(), node: 'node', hiveNodes: laneNodes(t), isUsed: () => true, hivePort, secret: SECRET, shimWords: () => [], language: () => 'en', claudePlanSidebar: () => false,
    editor: () => undefined, lspMuxFile: lspMuxBundle(),
    plugins: { dir: () => assert.fail('the lane machine runs no agent') }, host: fakeMachine(), ptys: createPtyHost(nodePtySpawn),
    hostCwd: tmpdir(), lend: async () => ({}), log: (line) => t.diagnostic(line),
  };
}

export const stdoutOf = async (machine: Machine, file: string, args: string[], opts?: ExecOptions): Promise<string> =>
  (await machine.exec(file, args, opts)).stdout;

/** The distro user's home: info() answers only after a call has waited for the helper's hello. */
export async function homeOf(machine: Machine): Promise<string> {
  await machine.exec('true', []);
  return machine.info().homedir;
}

export const hiveFolderOf = async (machine: Machine): Promise<string> => machine.paths.join(await homeOf(machine), ...WSL_FOLDER);

/** The real machine of the lane's distro (#948 decision 9), closed after the test. */
export function realWsl(t: TestContext, { hivePort = () => CLOSED_PORT }: { hivePort?: () => number } = {}): RealWsl {
  let machine = createWslMachine(DISTRO, laneDeps(t, hivePort));
  const made: string[] = [];
  // queued behind every hook the test registers later (a server's close above all), as tempDir's removal is: the machine goes last
  t.after(async () => {
    t.after(async () => {
      for (const path of made) await machine.fs.rm(path, { recursive: true, force: true }).catch((err: unknown) => t.diagnostic(`rm ${path}: ${String(err)}`));
      machine.close();
    });
  });
  return {
    get machine() { return machine; },
    reopen: (port) => {
      machine.close();
      machine = createWslMachine(DISTRO, laneDeps(t, port));
      return machine;
    },
    freshDir: async () => {
      const dir = (await stdoutOf(machine, 'mktemp', ['-d', machine.paths.join(await homeOf(machine), 'hive-948-XXXXXX')])).trim();
      made.push(dir);
      return dir;
    },
    removeAfter: (path) => { made.push(path); },
  };
}

/** Polls `check` until it holds; past `ms` the test fails naming `what`, with `explain()`'s text for the job's log. */
export async function within(ms: number, check: () => Promise<boolean>, what: string, explain: () => string = () => ''): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`${what}: not within ${ms} ms\n${explain()}`);
    await sleep(POLL_MS);
  }
}

const PGREP_NONE = 1; // pgrep's exit when nothing matched

/** Whether a process inside the distro has `marker` in its command line. pgrep runs as the helper's own child, never through a shell, so
 *  it matches neither itself nor a wrapper. */
export async function isRunning(machine: Machine, marker: string): Promise<boolean> {
  try {
    await machine.exec('pgrep', ['-f', '--', marker]);
    return true;
  } catch (err) {
    if (err instanceof MachineError && err.code === PGREP_NONE) return false;
    throw err;
  }
}

/** A terminal of the lane running `command` through the distro's shell, `env` laid over the run's. */
export const shellSpec = (ptyId: string, cwd: string, command: string, env: Record<string, string> = {}): RunSpec =>
  ({ ptyId, slug: 'hive-948', workspace: 'lane', cwd, terminal: true, run: { command, env } });

export interface PtyRun { output(): string; code(): number | undefined; kill(): Promise<void> }

/** The run started and subscribed: what it printed so far, its exit code once it ended, and its kill, which also runs after the test. */
export async function openPty(t: TestContext, machine: Machine, spec: RunSpec): Promise<PtyRun> {
  const handle = machine.pty.spawn(spec, { onExit: () => undefined, onError: (message) => t.diagnostic(`pty ${spec.ptyId}: ${message}`) });
  t.after(() => handle.kill());
  await handle.started;
  let output = '';
  let exitCode: number | undefined;
  const off = machine.pty.subscribe(spec.ptyId, (data) => { output += data; }, (code) => { exitCode = code; });
  assert.ok(off !== undefined, `pty ${spec.ptyId} ended before it was heard`);
  return { output: () => output, code: () => exitCode, kill: () => handle.kill() };
}
