// The viewer's one start at a time (#1321): a launch, Show Hive, Restart and the failure window's try again share the start in flight and the
// daemon an earlier one timed out on, so none of them spawns a second daemon beside it.
import { DaemonBootError, type StartedDaemon } from './daemon.js';

export function createStartHive({ ensure }: { ensure(pending?: number): Promise<StartedDaemon> }): () => Promise<StartedDaemon> {
  let running: Promise<StartedDaemon> | undefined;
  let pending: number | undefined;
  const run = async (): Promise<StartedDaemon> => {
    try {
      const daemon = await ensure(pending);
      pending = undefined;
      return daemon;
    } catch (err) {
      pending = err instanceof DaemonBootError ? err.pending : undefined;
      throw err;
    }
  };
  return () => {
    running ??= run().finally(() => { running = undefined; });
    return running;
  };
}
