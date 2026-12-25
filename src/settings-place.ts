// The save's step before the parse (#1326): each workspace's machine and stored path from its folder, by workspace-place.ts' rule, and the
// lock: a saved workspace never changes machine. A step of its own because the boot shares the parser and must never run wsl.exe.
import { machineQuery } from './config-machines.js';
import { LANGUAGES } from './language.js';
import type { MachineFor } from './machine.js';
import { machineRefusal, unavailableRefusal } from './machines.js';
import type { Refusal } from './server-tasks.js';
import { isNameMap, isRecord, workspaceRenamesRefusal } from './settings-save.js';
import { type Language, LOCAL_MACHINE, type MachineId, type SettingsBody, type Workspace, WSL_MACHINE_PREFIX } from './types.js';
import { isWslFolder, type Place, placeOf, type PlaceProblem, type WslFacts, wslUncOf } from './workspace-place.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const MACHINE_LOCKED = 'machine_locked';
const HOME = '~';

type Body = Partial<SettingsBody>;
type Row = Record<string, unknown> & { name: string; path: string; machine?: MachineId };

export interface PlaceDeps {
  platform: NodeJS.Platform;
  saved: readonly Workspace[] | undefined; // the config file's; undefined with no file, or one that does not parse
  facts(): Promise<WslFacts>; // wsl.exe's: up to 10 s when it hangs, so read at most once and only for a row that needs it
  machineFor: MachineFor;
  language: Language; // the Hive's, for a body that sends none
}

interface Lines {
  no_folder: string; not_windows_folder: string; no_default_distro: string; bad_folder: string;
  unknown_distro(distro: string, installed: string): string;
  locked(where: string | undefined): string; // the saved distro; undefined: Windows
}

const LINES: Record<Language, Lines> = {
  en: {
    no_folder: 'choose a folder',
    not_windows_folder: 'this is not a Windows folder: use a path like C:\\dev\\api',
    no_default_distro: 'the path does not say its distro, and WSL\'s default could not be read: use \\\\wsl.localhost\\<distro>\\…',
    bad_folder: 'this path does not name a folder inside a distro',
    unknown_distro: (distro, installed) => `the distro ${distro} does not exist on this computer · installed: ${installed}`,
    locked: (distro) => `a saved workspace cannot move to another machine, and this one runs on ${distro ?? 'Windows'}: choose a folder there, or create another workspace for this one`,
  },
  pt: {
    no_folder: 'escolha uma pasta',
    not_windows_folder: 'esta pasta não é do Windows: use um caminho como C:\\dev\\api',
    no_default_distro: 'o caminho não diz a distro, e a padrão do WSL não pôde ser lida: use \\\\wsl.localhost\\<distro>\\…',
    bad_folder: 'este caminho não indica uma pasta dentro de uma distro',
    unknown_distro: (distro, installed) => `a distro ${distro} não existe neste computador · instaladas: ${installed}`,
    locked: (distro) => `um workspace salvo não muda de máquina, e este roda ${distro === undefined ? 'no Windows' : `em ${distro}`}: escolha uma pasta de lá, ou crie outro workspace para esta`,
  },
};

const distroOf = (machine: MachineId | undefined): string | undefined =>
  (machine?.startsWith(WSL_MACHINE_PREFIX) ? machine.slice(WSL_MACHINE_PREFIX.length) : undefined);

function problemRefusal(name: string, problem: PlaceProblem, lines: Lines): Refusal {
  const line = problem.code === 'unknown_distro' ? lines.unknown_distro(problem.distro, problem.installed.join(', ')) : lines[problem.code];
  return { status: HTTP_BAD_REQUEST, message: `${name}: ${line}`, code: problem.code };
}

const lockedRefusal = (name: string, machine: MachineId, lines: Lines): Refusal =>
  ({ status: HTTP_CONFLICT, message: `${name}: ${lines.locked(distroOf(machine))}`, code: MACHINE_LOCKED, machine });

// A row whose fields are the right type; any other is the parser's to name
const isRow = (row: unknown): row is Row =>
  isRecord(row) && typeof row.name === 'string' && typeof row.path === 'string' && (row.machine === undefined || machineQuery(row.machine) !== undefined);

// The saved workspace a row is: the one renamed to its name, else its namesake, unless that one was renamed away: a row that takes its
// old name is a new workspace
function savedOf(name: string, saved: readonly Workspace[], renames: Record<string, string>): Workspace | undefined {
  const from = Object.entries(renames).find(([, to]) => to === name)?.[0] ?? (Object.hasOwn(renames, name) ? undefined : name);
  return saved.find((w) => w.name === from);
}

const onDistro = (distro: string): WslFacts => ({ wsl: true, distros: [distro], defaultDistro: distro });
const UNREAD: WslFacts = { wsl: true, distros: [] }; // for a folder that is no distro's: the rule answers local before it looks at them

// A workspace saved on a distro is judged against that distro alone, and a new row sent with a distro and a path of its own is already in
// stored form: neither runs wsl.exe, and the save's machine check answers for a distro that is not there
async function factsFor(path: string, machine: MachineId | undefined, isSaved: boolean, facts: () => Promise<WslFacts>): Promise<WslFacts> {
  if (!isWslFolder(path)) return UNREAD;
  const distro = distroOf(machine);
  return distro !== undefined && (isSaved || wslUncOf(path) === undefined) ? onDistro(distro) : facts();
}

const isSameDistro = (path: string, saved: string): boolean => {
  const distro = wslUncOf(path)?.distro.toLowerCase();
  return distro !== undefined && distro === wslUncOf(saved)?.distro.toLowerCase();
};

// Whether the folder is another machine's than the saved workspace's. One saved on Windows takes a distro's UNC folder only when it is already
// on one of the same distro: the switch of a saved workspace does not turn off
function isMoved(place: Place, saved: Workspace): boolean {
  const code = place.problem?.code;
  if (saved.machine !== LOCAL_MACHINE) return place.machine !== saved.machine || code === 'unknown_distro';
  if (place.machine !== LOCAL_MACHINE || code === 'no_default_distro') return true;
  const isReadable = code === undefined || code === 'unknown_distro';
  return isReadable && wslUncOf(place.path) !== undefined && !isSameDistro(place.path, saved.path);
}

// ~ is the distro's to know. info() answers only after a call has waited for the distro's helper, which the stat is
async function atHome({ machine: id, path }: Place, machineFor: MachineFor): Promise<{ path: string } | { refusal: Refusal }> {
  if (distroOf(id) === undefined || !path.startsWith(HOME)) return { path };
  const machine = machineFor({ machine: id });
  const refusal = await machineRefusal(machine, '/');
  if (refusal) return { refusal };
  try {
    return { path: machine.paths.join(machine.info().homedir, path.slice(HOME.length)) };
  } catch (err) {
    const gone = unavailableRefusal(err, id); // the distro stopped between the two calls
    if (gone) return { refusal: gone };
    throw err;
  }
}

interface Step { saved: readonly Workspace[]; renames: Record<string, string>; lines: Lines; facts(): Promise<WslFacts>; machineFor: MachineFor }

async function placeRow(row: unknown, step: Step): Promise<{ row: unknown } | { refusal: Refusal }> {
  if (!isRow(row)) return { row };
  const { name, machine: sent } = row;
  const path = row.path.trim();
  const saved = savedOf(name, step.saved, step.renames);
  if (saved && sent !== undefined && sent !== saved.machine) return { refusal: lockedRefusal(name, saved.machine, step.lines) };
  if (saved && path === saved.path) return { row: { ...row, machine: saved.machine, path } }; // unchanged: saves with WSL broken or its distro stopped
  const machine = saved?.machine ?? sent;
  const place = placeOf(path, machine, await factsFor(path, machine, saved !== undefined, step.facts));
  if (saved && isMoved(place, saved)) return { refusal: lockedRefusal(name, saved.machine, step.lines) };
  if (place.problem) return { refusal: problemRefusal(name, place.problem, step.lines) };
  const home = await atHome(place, step.machineFor);
  return 'refusal' in home ? home : { row: { ...row, machine: place.machine, path: home.path } };
}

const languageOf = (sent: unknown, own: Language): Language => LANGUAGES.find((l) => l === sent) ?? own;

/** The body with each workspace's machine and stored path (#1326), or the first refusal, before anything is parsed or written. Off win32 only
 *  workspaceRenames is checked and the body goes on as it is. */
export async function placeWorkspaces(body: Body, deps: PlaceDeps): Promise<{ body: Body } | { refusal: Refusal }> {
  const refusal = workspaceRenamesRefusal(body.workspaceRenames, body.workspaces, deps.saved?.map((w) => w.name));
  if (refusal) return { refusal };
  const rows: unknown = body.workspaces;
  if (deps.platform !== 'win32' || !Array.isArray(rows)) return { body };
  let known: Promise<WslFacts> | undefined;
  const step: Step = {
    saved: deps.saved ?? [], renames: isNameMap(body.workspaceRenames) ? body.workspaceRenames : {}, lines: LINES[languageOf(body.language, deps.language)],
    facts: () => { known ??= deps.facts(); return known; }, machineFor: deps.machineFor,
  };
  const placed: unknown[] = [];
  for (const row of rows as unknown[]) { // in turn: the first refusal ends the save, and no later distro is woken for its home
    const answer = await placeRow(row, step);
    if ('refusal' in answer) return answer;
    placed.push(answer.row);
  }
  return { body: { ...body, workspaces: placed as SettingsBody['workspaces'] } }; // a row the parser is to refuse is among them as it came
}
