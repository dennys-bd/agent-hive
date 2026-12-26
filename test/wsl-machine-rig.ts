// A distro's machine over the fake wsl.exe (#945), with every argv it ran and every child and log line it made: what the machine's own tests
// and those of its Node (#1314) share.
import { after, type TestContext } from 'node:test';
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { MachineError } from '../src/machine.js';
import { createPtyHost } from '../src/pty-host.js';
import { PROBE_LINE } from '../src/wsl/helper-install.js';
import { createHiveNodes, HIVE_NODE } from '../src/wsl/hive-node.js';
import { createWslMachine, type WslMachine, type WslMachineDeps } from '../src/wsl/wsl-machine.js';
import { buildHelperBundle, DISTRO, fakeWslDeps } from './fake-distro.js';
import { fakeMachine } from './fake-machine.js';
import { fakePtys } from './fakes.js';
import { tempDir } from './temp-dir.js';

export const BUNDLE = await buildHelperBundle({ after });
export const TOKEN = 'fake-token-945';
export const SECRET = '0'.repeat(64); // hive.secret's header takes 64 hex characters

export interface Rig {
  deps: WslMachineDeps; home: string; folder: string; argv: string[][]; logs: string[];
  children: { args: readonly string[]; child: ChildProcess }[]; fakePty: ReturnType<typeof fakePtys>;
}

export async function rigDeps(t: TestContext, over: Partial<WslMachineDeps> = {}, home?: string): Promise<Rig> {
  const distroHome = home ?? (await tempDir(t, 'wsl-distro-'));
  const pluginFolder = await tempDir(t, 'wsl-plugin-'); // never distroHome: the copy takes dot entries (#1330), the Hive's own .config folder there included
  const wsl = fakeWslDeps(distroHome);
  const argv: string[][] = [];
  const children: Rig['children'] = [];
  const logs: string[] = [];
  const fakePty = fakePtys();
  const deps: WslMachineDeps = {
    ...wsl,
    run: (file, args, opts) => { argv.push([file, ...args]); return wsl.run(file, args, opts); },
    spawn: (file, args, opts) => {
      argv.push([file, ...args]);
      const child = spawn(file, args, opts);
      children.push({ args, child });
      return child;
    },
    helperFile: BUNDLE, node: process.execPath, hivePort: () => 1, secret: SECRET, shimWords: () => [], language: () => 'en', claudePlanSidebar: () => false,
    editor: () => undefined, lspMuxFile: 'no-mux.mjs', // a run gets no language servers unless its test installs one (#1348)
    plugins: { dir: () => pluginFolder }, host: fakeMachine(), ptys: createPtyHost(fakePty.spawnPty), hostCwd: distroHome,
    // no workspace uses the distro, so the real pin is never downloaded: a test of the Hive's Node gives its own store (#1314)
    hiveNodes: createHiveNodes({ home: pluginFolder, pin: HIVE_NODE, onNode: () => undefined, log: (line) => logs.push(line) }), isUsed: () => false,
    lend: async () => ({ GH_TOKEN: TOKEN }), log: (line) => logs.push(line), ...over,
  };
  return { deps, home: distroHome, folder: join(distroHome, '.config', 'agent-hive', 'wsl'), argv, children, logs, fakePty };
}

export async function rig(t: TestContext, over: Partial<WslMachineDeps> = {}, home?: string): Promise<Rig & { machine: WslMachine }> {
  const r = await rigDeps(t, over, home);
  const machine = createWslMachine(DISTRO, r.deps);
  t.after(() => machine.close());
  return { ...r, machine };
}

export const refusedWith = (reason: string) => (err: unknown): boolean =>
  err instanceof MachineError && err.code === MachineError.UNAVAILABLE && err.reason === reason;
export const spawnedWith = (r: Rig, line: string): ChildProcess[] => r.children.filter((c) => c.args.includes(line)).map((c) => c.child);
export const probes = (r: Rig): number => r.argv.filter((a) => a.includes(PROBE_LINE)).length;
