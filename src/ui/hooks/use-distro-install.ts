import { useCallback, useEffect, useState } from 'react';
import { getJson, postJson } from '@/lib/api';
import { refusalToast } from '@/lib/refusal-toast';
import type { DistroInstall, MachineId } from '../../types.js';

type Tool = DistroInstall['tool'];
export interface OpenInstall { tool: Tool; ptyId: string; isExited: boolean }
export interface DistroInstallRead {
  installs: readonly DistroInstall[] | undefined; // undefined until they answer; [] when they could not be read, so every tool has its page
  terminal: OpenInstall | undefined; // the last one opened here, one per distro as the server has it
  isOpening: boolean;
  run(tool: Tool): Promise<void>;
  exit(): void;
  hide(): void;
}
interface Options { isNeeded: boolean; isChecking: boolean; reload(): Promise<void> }
type Refused = Error & { code?: string; body?: { tool?: Tool; reason?: string } };

// A distro busy with another tool, as after a reload of the page: that tool's POST answers the terminal already open
async function openedOn(path: string, tool: Tool): Promise<OpenInstall> {
  const post = async (each: Tool): Promise<OpenInstall> => ({ tool: each, ptyId: (await postJson<{ ptyId: string }>(`${path}/${each}`)).ptyId, isExited: false });
  try {
    return await post(tool);
  } catch (err) {
    const { code, body } = err as Refused;
    if (code !== 'install_busy' || body?.tool === undefined) throw err;
    return post(body.tool);
  }
}

/** How to install each tool on one distro (#1338), read while it lacks one and again after each check, and the terminal an install opened. */
export function useDistroInstall(machine: MachineId, { isNeeded, isChecking, reload }: Options): DistroInstallRead {
  const path = `/machines/${encodeURIComponent(machine)}/installs`;
  const [installs, setInstalls] = useState<readonly DistroInstall[]>();
  const [terminal, setTerminal] = useState<OpenInstall>();
  const [isOpening, setOpening] = useState(false);
  useEffect(() => {
    if (!isNeeded || isChecking) return;
    let isLive = true;
    const settle = (list: readonly DistroInstall[]): void => { if (isLive) setInstalls(list); };
    getJson<{ installs?: DistroInstall[] }>(path).then((answer) => settle(answer.installs ?? []), () => settle([]));
    return () => { isLive = false; };
  }, [path, isNeeded, isChecking]);
  const run = async (tool: Tool): Promise<void> => {
    setOpening(true);
    try {
      setTerminal(await openedOn(path, tool));
    } catch (err) {
      refusalToast(err as Refused);
      if ((err as Refused).body?.reason === 'stopped') await reload();
    } finally {
      setOpening(false);
    }
  };
  const exit = useCallback(() => setTerminal((held) => held && { ...held, isExited: true }), []);
  return { installs, terminal, isOpening, run, exit, hide: () => setTerminal(undefined) };
}
