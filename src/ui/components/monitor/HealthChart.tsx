import type { HealthPoint } from '../../../health/types.js';
import { type ChartPoint, chartLines } from '@/lib/monitor-health';

const FLOOR = 100;
const at = ({ x, y }: ChartPoint): string => `${x.toFixed(1)},${y.toFixed(1)}`;
const lineOf = (points: readonly ChartPoint[]): string => `M${points.map(at).join('L')}`;
const areaOf = (points: readonly ChartPoint[]): string => `M${points[0].x.toFixed(1)},${FLOOR}L${points.map(at).join('L')}L${points[points.length - 1].x.toFixed(1)},${FLOOR}Z`;

interface HealthChartProps { points: readonly HealthPoint[]; max: number; now: number; label: string; isHigh?: boolean }

/** The last 30 minutes of a figure (#984), always on an axis of 30. One path holds every piece, since a sleep breaks the line. With nothing to
 * draw the box keeps its height, so the section does not jump when the points come. */
export function HealthChart({ points, max, now, label, isHigh = false }: HealthChartProps) {
  const lines = chartLines(points, max, now);
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={label} className="block h-[26px] w-full flex-none overflow-visible">
      <title>{label}</title>
      {lines.length > 0 && (
        <>
          <path d={lines.map(areaOf).join('')} className={isHigh ? 'fill-waiting/14' : 'fill-foreground/9'} />
          <path d={lines.map(lineOf).join('')} vectorEffect="non-scaling-stroke" strokeWidth={1.25} className={`fill-none ${isHigh ? 'stroke-waiting' : 'stroke-soft'}`} />
        </>
      )}
    </svg>
  );
}
