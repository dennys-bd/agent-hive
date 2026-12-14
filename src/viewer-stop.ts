// The viewer's stop (#193, #194, #552, #1166): Quit, Restart and "restart to update" share one order and one guard, so the confirm, the
// detached windows' close and the daemon's stop always come before what follows, and two stops never overlap. Electron-free, so
// node:test drives it with fakes.

export type StopAction = 'quit' | 'restart';

export interface ViewerStopDeps {
  confirm(action: StopAction): Promise<boolean>; // main.ts's confirmStop: asks only when a stop would kill a worker
  closeDetached(): Promise<boolean>; // main.ts's closeDetachedWindows
  stopDaemon(): Promise<void>;
}

export interface ViewerStop {
  isStopping(): boolean;
  /** confirm → close → stop → then. A cancelled confirm or a refused close returns false without stopping; a second run while one is in
   * flight returns false at once. A rejection of stopDaemon or then propagates, after the guard is released. */
  run(action: StopAction, then: () => Promise<void> | void): Promise<boolean>;
}

export function createViewerStop(deps: ViewerStopDeps): ViewerStop {
  let isStopping = false;
  return {
    isStopping: () => isStopping,
    run: async (action, then) => {
      if (isStopping) return false;
      isStopping = true;
      try {
        // The detached windows close after the confirm and before the stop (#552): a Cancel in one's unsaved-edits dialog stops it there,
        // so it never leaves a viewer over a stopped daemon
        if (!(await deps.confirm(action)) || !(await deps.closeDetached())) return false;
        await deps.stopDaemon();
        await then();
        return true;
      } finally {
        isStopping = false;
      }
    },
  };
}
