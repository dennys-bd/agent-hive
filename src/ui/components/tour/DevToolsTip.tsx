// The Developer Tools tip (#937, docs/agent/design/tour.hv.html): the card outside the tour, while the permission is missing. "Don't show
// again" holds until the app loses the permission once more; the × only until the Hive next opens, which App keeps.
import { useReducer } from 'react';
import { DevToolsCard } from '@/components/tour/DevToolsCard';
import type { DevTools } from '@/hooks/use-dev-tools';
import { dismissTip, tipDismissedAt } from '@/lib/tour-state';

interface DevToolsTipProps { devTools: DevTools; onClose(): void }

export function DevToolsTip({ devTools: { known, refresh }, onClose }: DevToolsTipProps) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  if (!known?.supported || known.status === 'unknown' || known.status === 'allowed') return null;
  const { app, losses, status } = known;
  if (status === 'notAllowed' && tipDismissedAt(app.id) === losses) return null;
  return (
    <DevToolsCard
      info={known} refresh={refresh} isLost={losses > 0} close={{ label: 'devTools.close', onClose }}
      onDismiss={() => { dismissTip(app.id, losses); redraw(); }}
    />
  );
}
