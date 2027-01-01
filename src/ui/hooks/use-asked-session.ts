import { useEffect } from 'react';
import { act, focusOrOpen } from '@/components/actions';
import { type Activity, activityKey } from '@/lib/activities';
import { sessionPath } from '@/lib/copy-targets';
import { clearAskedSession, useAskedTarget } from '@/lib/open-workspace';
import type { SessionTarget } from '@/lib/proposal-session';
import { shownSize } from '@/lib/xterm-setup';
import type { OpenResult } from '../../types';

const runOf = (activity: Activity, { runId, sessionId }: SessionTarget) =>
  activity.runs.find((run) => run.ptyId === runId) ?? (sessionId === undefined ? undefined : activity.runs.find((run) => run.identity?.id === sessionId));

/** Opens the session asked for from outside the dashboard (#1410): its live run's tab, a captured one's terminal (#696), else the session
 *  resumed in a new run. Looked up here and not at the click: Settings may have asked about unsaved changes in between. One whose activity is no
 *  longer listed is dropped, so it never opens by surprise later. */
export function useAskedSession(activities: Activity[], open: (key: string) => void, openRun: (key: string, ptyId: string) => void): void {
  const target = useAskedTarget();
  useEffect(() => {
    if (target === undefined) return;
    clearAskedSession();
    const activity = activities.find((a) => a.activity.id === target.activityId);
    if (activity === undefined) return;
    const key = activityKey(activity);
    const run = runOf(activity, target);
    if (run !== undefined) {
      const tab = run.terminalId ?? run.ptyId;
      focusOrOpen(key, tab, () => openRun(key, tab)); // #554: in its detached window when one holds it
      return;
    }
    open(key);
    const { activityId, sessionId } = target;
    if (sessionId === undefined) return;
    void act<OpenResult>(`${sessionPath({ activityId, sessionId })}/open`, { size: shownSize() }).then((result) => { if (result?.ptyId !== undefined) openRun(key, result.ptyId); });
  }, [target, activities, open, openRun]);
}
