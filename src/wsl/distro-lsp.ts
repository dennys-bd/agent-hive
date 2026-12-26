// The language servers of a claude run in a distro (#1348). A local run's plugin bridges to the Hive's LSP host over a WebSocket, which the
// distro's relay does not carry, so here every entry starts the server installed in the distro itself. The files are worked out per run and
// written with the run's own: an install or a saved setting reaches the next run, and nothing wakes a distro at boot.
import { distroDirs } from '../agents.js';
import { runners } from '../agents/registry.js';
import { findOnPath } from '../formatter-detect.js';
import type { Launch } from '../languages.js';
import type { Machine } from '../machine.js';
import type { AgentId, EditorConfig } from '../types.js';
import { renderDistroLsp, workerLaunches, type WorkerLspFiles } from '../worker-lsp.js';
import { distroRoot, putFile } from './distro-home.js';
import { BUNDLE_MAX } from './helper-install.js';

const MUX_FILE = 'lsp-mux.mjs';
const DRAFT_MUX: Launch = { command: 'node', args: [] };

export interface DistroLsp { dir: string; files: { path: string; text: string }[] }
export interface DistroLspRun { agent: AgentId; workspace: string; path: string; dir: string } // path: the run's own PATH; dir: the plugin's folder
export interface DistroLspDeps {
  machine: Machine; // the distro's
  editor(): EditorConfig | undefined; // the live config's; undefined: no plugin
  muxFile(): Promise<string>; // the mux's path in the distro, copied on first need (muxCopy)
  log(line: string): void;
  hiveNode?(): string | undefined; // the Hive's own Node there (#1314), when the helper runs on it
}

// The class and the code only: an fs error's message holds a path of the user's
function errorName(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const { code } = err as { code?: unknown }; // a MachineError's, or node's own from the host's disk
  return typeof code === 'string' || typeof code === 'number' ? `${err.name} ${code}` : err.name;
}

// The Hive's Node when the helper runs on it (#1314): the distro's own is missing, older or broken then. Otherwise the PATH's, on the mux's
// copy; undefined leaves every entry plain, since a checker never costs the agent its language server
async function muxLaunch({ machine, muxFile, log, hiveNode }: DistroLspDeps, workspace: string, path: string): Promise<Launch | undefined> {
  const node = hiveNode?.() ?? await findOnPath(machine.fs, 'node', path, { platform: 'linux' });
  if (node === undefined) return undefined;
  try {
    return { command: node, args: [await muxFile()] };
  } catch (err) {
    log(`wsl worker lsp ${workspace}: the checkers are left out (${errorName(err)})`);
    return undefined;
  }
}

async function filesOf(deps: DistroLspDeps, editor: EditorConfig, run: DistroLspRun): Promise<WorkerLspFiles | undefined> {
  const { machine } = deps;
  const { arch, homedir } = machine.info();
  const path = distroDirs(run.path, homedir).join(':'); // a Windows node under /mnt/c is never the distro's
  const launches = await workerLaunches(distroRoot(machine), path, arch === 'arm64' ? 'arm64' : 'x64', 'linux', machine);
  const render = (mux: Launch | undefined): WorkerLspFiles | undefined => renderDistroLsp({ editor }, run.workspace, launches, mux, run.dir, machine.paths);
  // rendered once to learn whether an entry has a checker: only then is the mux copied
  const draft = render(DRAFT_MUX);
  if (draft === undefined || Object.keys(draft.manifests).length === 0) return draft;
  return render(await muxLaunch(deps, run.workspace, path));
}

/** The plugin of one run (#1348): its folder and its files, as text to write with the run's own. Undefined for an agent that loads none, for no
 * server in the workspace, and for a lookup that failed, which is logged. Never rejects: a run starts without its language servers. */
export async function distroLsp(deps: DistroLspDeps, run: DistroLspRun): Promise<DistroLsp | undefined> {
  const { lspPlugin } = runners[run.agent];
  if (lspPlugin({}).length === 0) return undefined;
  try {
    const editor = deps.editor();
    const files = editor === undefined ? undefined : await filesOf(deps, editor, run);
    if (files === undefined) return undefined;
    const at = (name: string): string => deps.machine.paths.join(run.dir, name);
    const manifests = Object.entries(files.manifests).map(([name, manifest]) => ({ path: at(name), text: `${JSON.stringify(manifest, null, 2)}\n` }));
    return { dir: run.dir, files: [...manifests, ...lspPlugin(files.servers).map((file) => ({ path: at(file.path), text: file.content }))] };
  } catch (err) {
    deps.log(`wsl worker lsp ${run.workspace}: no language servers (${errorName(err)})`);
    return undefined;
  }
}

/** The packaged mux copied into the distro's Hive folder, on the first call (#1348): one copy for every caller, tried again after a failure. */
export function muxCopy(machine: Machine, host: Machine, file: string): () => Promise<string> {
  let copying: Promise<string> | undefined;
  const copy = async (): Promise<string> => {
    const target = machine.paths.join(distroRoot(machine), MUX_FILE);
    await putFile(machine, target, await host.fs.readFile(file, { maxBytes: BUNDLE_MAX }));
    return target;
  };
  return () => {
    copying ??= copy().catch((err: unknown) => {
      copying = undefined;
      throw err;
    });
    return copying;
  };
}
