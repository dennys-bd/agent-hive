// A distro's paths and their Windows UNC names (#939): the host reaches a distro's disk as \\wsl.localhost\<distro>\..., the distro as /....
// The strings are workspace-place.ts' (#1326), which the page shares; here a path they refuse is a MachineError, as any machine call's is.
import { MachineError } from '../machine.js';
import { distroPathOf, uncPathOf, wslUncOf } from '../workspace-place.js';

const badPath = (p: string): MachineError => new MachineError(`not a path of this distro: ${p}`, { code: MachineError.BAD_PATH });

/** The UNC path of an absolute distro path. A relative one has no place on the host's side, so it is refused. */
export function toWindowsPath(distro: string, p: string): string {
  const unc = uncPathOf(distro, p);
  if (unc === undefined) throw badPath(p);
  return unc;
}

/** The distro path of a UNC path of that distro, normalized. Anything else is refused: another distro, a local path, a .. above the root, a
 *  name Windows cannot hold. */
export function toDistroPath(distro: string, unc: string): string {
  const parts = wslUncOf(unc);
  const path = parts?.distro.toLowerCase() === distro.toLowerCase() ? distroPathOf(parts) : undefined;
  if (path === undefined) throw badPath(unc);
  return path;
}
