import { useEffect, useRef } from 'react';
import { type Activity, activityKey } from '@/lib/activities';
import { isNeedingUser } from '@/lib/monitor-grid';
import { startedNeeding } from '@/lib/monitor-organize';
import { pinByItself, readStoredMonitorView } from '@/lib/monitor-view';

/** fixar sozinho (#967): pins what starts to need the user, under any view. It keeps count with the switch off too, so turning it on pins nothing
 * that already waited; and a key that left the list keeps its last flag, so a list that empties and comes back pins nothing. */
export function useAutoPin(activities: readonly Activity[]): void {
  const before = useRef<ReadonlyMap<string, boolean>>(undefined);
  useEffect(() => {
    const now = new Map(activities.map((activity) => [activityKey(activity), isNeedingUser(activity)] as const));
    const started = startedNeeding(before.current, now);
    before.current = new Map([...(before.current ?? []), ...now]);
    if (started.length > 0 && readStoredMonitorView().autoPin) pinByItself(started); // the stored switch: organizar's is not decided yet
  }, [activities]);
}
