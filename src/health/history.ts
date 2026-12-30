import type { HealthPoint } from './types.js';

const POINTS_MAX = 180; // 30 minutes at one sample every 10 s
const SPAN_MS = 30 * 60 * 1000;

/** The history with one more point. The age counts besides the cap: a machine that slept would otherwise show hours in a chart of 30 minutes. */
export function append(points: readonly HealthPoint[], point: HealthPoint): HealthPoint[] {
  const oldest = point.at - SPAN_MS;
  return [...points.filter(({ at }) => at >= oldest), point].slice(-POINTS_MAX);
}
