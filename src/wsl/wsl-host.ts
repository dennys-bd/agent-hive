// Whether Windows has WSL and which distro is the default (#1323). Windows ships a wsl.exe with no WSL behind it, so only a listed distro
// counts as installed. Read on every call: a distro can be installed, or the default changed, between two reads.
import type { HostFacts } from '../types.js';
import { defaultDistro, listDistros, type WslDeps } from './wsl-exe.js';

/** The host's WSL facts plus the names behind them, for a caller that checks a name against the list. */
export interface WslHost extends HostFacts {
  distros: string[]; // in wsl.exe -l -q order; [] off win32 or with no WSL
}

/** Never rejects: a wsl.exe that is missing, fails or hangs lists nothing and marks nothing. */
export async function wslHost({ platform, wsl }: { platform: NodeJS.Platform; wsl: WslDeps }): Promise<WslHost> {
  if (platform !== 'win32') return { distros: [] };
  const [distros, marked] = await Promise.all([listDistros(wsl), defaultDistro(wsl)]);
  if (distros.length === 0) return { wsl: false, distros };
  // -l -v also prints a distro being installed or removed, which no workspace can be on
  return { wsl: true, distros, ...(marked !== undefined && distros.includes(marked) && { defaultDistro: marked }) };
}
