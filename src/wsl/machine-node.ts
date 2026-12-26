// What one distro's machine does about the Hive's Node (#1314): the job that brings it when the probe found none, the wait for it, and the
// background update of an older one. The store holds what outlives a start: the running job and the reason a failed one left.
import { MachineError } from '../machine.js';
import type { MachineId } from '../types.js';
import { type BringProbe, CLOSED, type InstallDeps, NODE_DOWNLOADING, NODE_FAILED, NODE_NEEDED, type RunProbe, unavailable } from './helper-install.js';
import { bringNode, causeOf, type NodeStore } from './hive-node.js';

export interface MachineNodeDeps {
  id: MachineId;
  install: InstallDeps;
  store: NodeStore;
  isUsed(): boolean; // a saved workspace names the distro
  closing: AbortSignal;
  log(line: string): void;
}
export interface MachineNode {
  held(): string | undefined; // why no start is tried: a job runs, or one failed
  missing(probe: BringProbe): string; // the reason of a start that found no Node; starts the job when the distro is used
  started(probe: RunProbe): void; // the helper runs: an older Node of the Hive's is replaced beside it
  whenReady(ready: () => Promise<unknown>): Promise<void>;
}

export function createMachineNode({ id, install, store, isUsed, closing, log }: MachineNodeDeps): MachineNode {
  let wanted: BringProbe | undefined; // the last start's that found none
  let hasBrought = false; // since the last helper: a probe that still finds none is a failure, not another download
  let isUpdating = false;
  const copyTo = (folder: string) => (archive: string, signal: AbortSignal): Promise<void> => bringNode(install, folder, archive, store.pin, signal);
  // false when the Hive or the machine closed first
  const bring = async (probe: BringProbe): Promise<boolean> => {
    const hasEnded = await store.bring(id, probe.fallback, copyTo(probe.folder), closing);
    if (hasEnded && store.stateOf(id) === undefined) hasBrought = true;
    return hasEnded;
  };
  const update = async (folder: string): Promise<void> => {
    try {
      await copyTo(folder)(await store.archive(closing), closing);
    } catch (err) {
      if (!closing.aborted) log(`${id}: the Hive's Node could not be updated: ${causeOf(err)}`);
    }
    isUpdating = false;
  };
  return {
    held: () => store.stateOf(id),
    missing: (probe) => {
      wanted = probe;
      if (hasBrought) {
        hasBrought = false;
        store.fail(id);
        return NODE_FAILED;
      }
      if (!isUsed()) return NODE_NEEDED;
      void bring(probe); // never rejects
      return NODE_DOWNLOADING;
    },
    started: ({ folder, isOutdated }) => {
      hasBrought = false;
      if (!isOutdated || isUpdating) return;
      isUpdating = true;
      void update(folder);
    },
    whenReady: async (ready) => {
      store.forget(id);
      const reason = await ready().then(() => undefined, (err: unknown) => {
        if (err instanceof MachineError && (err.reason === NODE_NEEDED || err.reason === NODE_DOWNLOADING)) return err.reason;
        throw err;
      });
      if (reason === undefined) return;
      // a job that ended since the refusal is not started again
      const isDue = reason === NODE_NEEDED || store.stateOf(id) === NODE_DOWNLOADING;
      if (wanted !== undefined && isDue && !(await bring(wanted))) throw unavailable(id, CLOSED);
      await ready();
    },
  };
}
