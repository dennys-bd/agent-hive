// Where a workspace runs, from its folder (#1326): one rule for the page and the save. No node: import, nor a value import of a file that has
// one, so the page can load it. Nothing here throws: a refused path is undefined or a problem's code, and the words are the caller's.
import { type HostFacts, LOCAL_MACHINE, type MachineId, type Workspace, WSL_MACHINE_PREFIX } from './types.js';

const LAST_CONTROL = 0x1f;
const DEL = 0x7f;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const WINDOWS_FORBIDDEN = /["<>|?*:\x00-\x1f]/;
const UNC_HOSTS = ['wsl.localhost', 'wsl$'];
const HOME = '~';

/** What the rule needs of the host: GET /machines' facts plus the distros' names. wsl absent: not a Windows. */
export interface WslFacts extends HostFacts { distros: readonly string[] }

export type PlaceProblem =
  | { code: 'no_folder' }
  | { code: 'not_windows_folder' }
  | { code: 'no_default_distro' }
  | { code: 'unknown_distro'; distro: string; installed: readonly string[] }
  | { code: 'bad_folder' };

/** With a problem, machine and path are what was given, never to be saved. */
export interface Place { machine: MachineId; path: string; problem?: PlaceProblem }

/** A \\wsl.localhost\<distro>\… or \\wsl$\<distro>\… path, split; the distro as typed, '' when there is none. */
export interface WslUnc { distro: string; segments: readonly string[] }

// A distro name as `wsl -d` takes it: non-empty, no path separator, no control character, no leading '-' (it reaches wsl.exe's argv, where it would read as a flag)
export const isDistro = (name: string): boolean =>
  name !== '' && !name.startsWith('-') && !name.includes('/') && !name.includes('\\') && ![...name].some((c) => c.charCodeAt(0) <= LAST_CONTROL || c.charCodeAt(0) === DEL);

/** The path as a WSL UNC one, or undefined. Windows takes / for \ in a UNC path, and reads the host without case. */
export function wslUncOf(path: string): WslUnc | undefined {
  const [first, second, host = '', distro = '', ...segments] = path.split(/[\\/]/);
  if (first !== '' || second !== '' || !UNC_HOSTS.includes(host.toLowerCase())) return undefined;
  return { distro, segments };
}

const isDistroFolder = (path: string): boolean => path.startsWith('/') || path.startsWith(HOME);

/** Whether the folder is a distro's, by any of its spellings: the ones the host's WSL facts matter for. */
export const isWslFolder = (path: string): boolean => wslUncOf(path) !== undefined || isDistroFolder(path);

/** The distro's own path of a UNC one, normalized; undefined for a .. above the root or a name Windows cannot hold. */
export function distroPathOf({ segments }: WslUnc): string | undefined {
  // posix.normalize swallows a .. at the root, so the walk is by hand: a .. with nothing above it is an escape
  const kept: string[] = [];
  for (const segment of segments) {
    if (WINDOWS_FORBIDDEN.test(segment)) return undefined;
    if (segment === '..') {
      if (kept.pop() === undefined) return undefined;
    } else if (segment !== '' && segment !== '.') kept.push(segment);
  }
  return `/${kept.join('/')}`;
}

/** The UNC path of an absolute distro path, normalized; undefined for a relative path, a bad distro or a name Windows cannot hold. */
export function uncPathOf(distro: string, path: string): string | undefined {
  if (!path.startsWith('/') || !isDistro(distro)) return undefined;
  const kept: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') kept.pop(); // at the root it stays there, as posix.normalize has it
    else if (segment !== '' && segment !== '.') kept.push(segment);
  }
  // a Linux file name may hold a backslash, which Windows reads as a separator: a\..\..\b would climb out of the distro
  // and a " < > | ? * : or control character, which no Windows name holds, would end a quoted argument (explorer.exe's /select,"...")
  if (kept.some((segment) => segment.includes('\\') || WINDOWS_FORBIDDEN.test(segment))) return undefined;
  return `\\\\wsl.localhost\\${distro}\\${kept.join('\\')}`;
}

// The switch off is `local` with the UNC path kept: slow, and still checked as one that is converted
function placeUnc(path: string, unc: WslUnc, machine: MachineId | undefined, distros: readonly string[]): Pick<Place, 'problem'> | Place {
  if (unc.distro === '') return { problem: { code: 'bad_folder' } };
  const listed = distros.find((name) => name.toLowerCase() === unc.distro.toLowerCase()); // Windows reads the share without case; two spellings would be two machines
  if (listed === undefined) return { problem: { code: 'unknown_distro', distro: unc.distro, installed: distros } };
  const inside = distroPathOf(unc);
  if (inside === undefined) return { problem: { code: 'bad_folder' } };
  return machine === LOCAL_MACHINE ? { machine: LOCAL_MACHINE, path } : { machine: `${WSL_MACHINE_PREFIX}${listed}`, path: inside };
}

function placeInDistro(path: string, machine: MachineId | undefined, defaultDistro: string | undefined): Pick<Place, 'problem'> | Place {
  if (path.startsWith(HOME) && path !== HOME && !path.startsWith(`${HOME}/`)) return { problem: { code: 'bad_folder' } }; // ~name: another user's home
  if (machine?.startsWith(WSL_MACHINE_PREFIX)) return { machine, path };
  return defaultDistro === undefined ? { problem: { code: 'no_default_distro' } } : { machine: `${WSL_MACHINE_PREFIX}${defaultDistro}`, path };
}

/** The machine and the stored path of a workspace's folder (#1326). machine: the one sent; `local` with a WSL UNC folder is the switch off, and
 *  absent, the folder decides. A ~ folder comes back as written: only the save, which can ask the distro, resolves it. */
export function placeOf(folder: string, machine: MachineId | undefined, facts: WslFacts): Place {
  const path = folder.trim();
  const given: Place = { machine: machine ?? LOCAL_MACHINE, path };
  if (path === '') return { ...given, problem: { code: 'no_folder' } };
  if (facts.wsl === undefined) return given;
  if (!isWslFolder(path)) return { machine: LOCAL_MACHINE, path }; // a drive, another share, or a relative path, which is the parser's to refuse
  if (!facts.wsl) return { ...given, problem: { code: 'not_windows_folder' } };
  const unc = wslUncOf(path); // before the / rule: //wsl.localhost/… is a UNC path
  return { ...given, ...(unc ? placeUnc(path, unc, machine, facts.distros) : placeInDistro(path, machine, facts.defaultDistro)) };
}

/** One distro's own facts: a workspace saved on it is judged against that distro alone, listed or not. */
export const factsOn = (distro: string): WslFacts => ({ wsl: true, distros: [distro], defaultDistro: distro });

const isSameDistro = (path: string, saved: string): boolean => {
  const distro = wslUncOf(path)?.distro.toLowerCase();
  return distro !== undefined && distro === wslUncOf(saved)?.distro.toLowerCase();
};

/** Whether the folder is another machine's than the saved workspace's. One saved on Windows takes a distro's UNC folder only when it is already
 *  on one of the same distro: the switch of a saved workspace does not turn off. The page and the save share it (#1327). */
export function isMoved(place: Place, saved: Pick<Workspace, 'machine' | 'path'>): boolean {
  const code = place.problem?.code;
  if (saved.machine !== LOCAL_MACHINE) return place.machine !== saved.machine || code === 'unknown_distro';
  if (place.machine !== LOCAL_MACHINE || code === 'no_default_distro') return true;
  const isReadable = code === undefined || code === 'unknown_distro';
  return isReadable && wslUncOf(place.path) !== undefined && !isSameDistro(place.path, saved.path);
}
