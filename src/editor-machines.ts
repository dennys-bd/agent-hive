// The editor's installs per machine (#1346): this computer's installer, and one per WSL distro, made on its first use over that machine's disk,
// programs and PATH. The host downloads, with its own limits, and the bytes cross to the distro in batches: none lands on the host's disk.
import { Writable } from 'node:stream';
import { distroDirs } from './agents.js';
import { createInstaller, type Installer, type InstallDisk, type InstallerDeps, type InstallerEvent, type StepExec, type StepExecError } from './editor-install.js';
import { type Machine, type Machines, toMachineError } from './machine.js';
import { machineRefusal } from './machines.js';
import { ABORT_ERR } from './remote/machine-wire.js';
import type { Refusal } from './server-tasks.js';
import { type EditorInstallEvent, type InstallTarget, LOCAL_MACHINE, type MachineId, type ServerId } from './types.js';
import { distroRoot } from './wsl/distro-home.js';
import type { VersionedMachine } from './wsl/distro-status.js';

export interface EditorMachines {
  /** The installer of a request's machine, absent for this computer, or why it has none. A stopped distro is refused, never woken. */
  at(machine: unknown): Promise<Installer | Refusal>;
}
export interface EditorMachinesDeps {
  local: Omit<InstallerDeps, 'onState' | 'beforeSwap'>;
  machines: Machines;
  check(machine: unknown): Promise<Refusal | undefined>; // server-machines.ts' distroRefusal: from wsl.exe's listings alone
  onState(event: EditorInstallEvent): void;
  stopServer(id: ServerId, machine: MachineId): Promise<void>; // the editor's processes of a server, before a swap moves the folder they run from (#1347)
}
type OnMachine = Required<Pick<InstallerDeps, 'onState' | 'beforeSwap'>>;

const ROOT = '/'; // a distro's disk always has it: the stat only waits for the helper
const BATCH = 1024 * 1024; // a frame holds 64 MiB, and the ptys share the link: small enough to let them through

// The bytes gathered up to BATCH, then one append at a time. A failed one is never sent again: an append is not idempotent
function batched(append: (bytes: Buffer) => Promise<void>): Writable {
  let held: Buffer[] = [];
  let size = 0;
  const flush = async (): Promise<void> => {
    if (size === 0) return;
    const bytes = Buffer.concat(held);
    held = [];
    size = 0;
    await append(bytes);
  };
  return new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      held.push(chunk);
      size += chunk.length;
      if (size < BATCH) done();
      else flush().then(() => done(), done);
    },
    final: (done) => { flush().then(() => done(), done); },
  });
}

const diskOf = ({ fs }: Machine): InstallDisk => ({ ...fs, sink: (file) => batched((bytes) => fs.appendFile(file, bytes)) });

// The machine's failure as execFile gives one: a cancel is an AbortError there
function stepErrorOf(err: unknown): StepExecError {
  const failure = toMachineError(err);
  return failure.code === ABORT_ERR ? Object.assign(new Error('cancelled'), { name: 'AbortError' }) : failure;
}

const execOf = (machine: Machine): StepExec => ({
  execFile: (file, args, { env, cwd, signal, timeout, maxBuffer }, done) => {
    machine.exec(file, [...args], { env, cwd, signal, timeout, maxBuffer })
      .then(({ stdout }) => done(null, stdout, ''), (err: unknown) => done(stepErrorOf(err), '', toMachineError(err).stderr));
  },
});

// PATH: the distro's own folders, so a Windows npm is never taken for its. GH_TOKEN: the machine lends the chosen account's to a call that
// names none, and npm and go run other people's code
const envOf = (machine: Machine): NodeJS.ProcessEnv => {
  const { path, homedir } = machine.info();
  return { PATH: distroDirs(path, homedir).join(':'), GH_TOKEN: '' };
};

function distroInstaller(machine: VersionedMachine, { registries, downloads }: EditorMachinesDeps['local'], on: OnMachine): Installer {
  const installer = createInstaller({
    home: distroRoot(machine), platform: 'linux', arch: machine.info().arch === 'arm64' ? 'arm64' : 'x64', usesOwnTools: true,
    env: () => envOf(machine), disk: diskOf(machine), paths: machine.paths, exec: execOf(machine), registries, downloads, ...on,
  });
  return {
    servers: () => installer.servers(),
    installs: () => installer.installs(),
    act: async (target, action) => {
      if (action === 'recheck') await machine.readTools?.(); // the PATH now, not the one the helper started with (#1324)
      return installer.act(target, action);
    },
  };
}

export function createEditorMachines(deps: EditorMachinesDeps): EditorMachines {
  const on = (machine: MachineId): OnMachine => ({
    onState: (event: InstallerEvent) => deps.onState({ ...event, machine }),
    beforeSwap: async (target: InstallTarget) => { if (target.kind === 'server') await deps.stopServer(target.id, machine); },
  });
  const local = createInstaller({ ...deps.local, ...on(LOCAL_MACHINE) });
  const distros = new Map<MachineId, Installer>(); // kept: what runs and what failed lives in the installer
  return {
    at: async (asked) => {
      if (asked === undefined || asked === LOCAL_MACHINE) return local;
      const refused = await deps.check(asked);
      if (refused !== undefined) return refused;
      const id = asked as MachineId; // the check answers only for one wsl.exe lists
      const machine: VersionedMachine = deps.machines.for({ machine: id });
      // before anything is read: a disk that does not answer reads as one with no tool and no install
      const unavailable = await machineRefusal(machine, ROOT);
      if (unavailable !== undefined) return unavailable;
      const known = distros.get(id) ?? distroInstaller(machine, deps.local, on(id));
      distros.set(id, known);
      return known;
    },
  };
}
