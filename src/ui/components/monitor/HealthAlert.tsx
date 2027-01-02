import { CircleAlertIcon } from 'lucide-react';
import type { HealthSnapshot } from '../../../health/types.js';
import { revealActivity } from '@/components/monitor/reveal-activity';
import { currentLanguage, LOCALE, t, tPlural } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { idleHolders, sizeText } from '@/lib/monitor-health';

// The names are joined by their keys, which are unique where two labels may not be
function IdleNames({ idle }: { idle: ReturnType<typeof idleHolders> }) {
  const byKey = new Map(idle.activities.map((activity) => [activity.key, activity]));
  const parts = new Intl.ListFormat(LOCALE[currentLanguage()], { type: 'conjunction' }).formatToParts(byKey.keys());
  return (
    <span>
      {parts.map(({ type, value }) => {
        const activity = type === 'element' ? byKey.get(value) : undefined;
        if (activity === undefined) return value;
        return <button key={value} type="button" onClick={() => revealActivity(activity)} className="underline underline-offset-2">{activity.label}</button>;
      })}
      {' '}{tPlural('monitor.machine.idle', idle.activities.length, { size: sizeText(idle.ram) })}
    </span>
  );
}

interface HealthAlertProps { notRunning: HealthSnapshot['notRunning']; activities: readonly Activity[]; isSwapRising: boolean }

/** What high memory pressure says (#984): who holds memory with nothing running. Its title stands alone until the daemon's first table. */
export function HealthAlert({ notRunning, activities, isSwapRising }: HealthAlertProps) {
  const idle = idleHolders(notRunning, activities);
  return (
    <div role="status" className="mb-1 flex flex-col gap-1 rounded-lg border border-waiting bg-waiting/12 p-2 leading-4">
      <span className="flex items-center gap-1.5 font-medium">
        <CircleAlertIcon aria-hidden="true" className="size-3.5 flex-none text-waiting" />
        <span>{[t('monitor.machine.alert'), ...(isSwapRising ? [t('monitor.machine.swapRising')] : [])].join(' · ')}</span>
      </span>
      {idle.activities.length > 0 && <IdleNames idle={idle} />}
    </div>
  );
}
