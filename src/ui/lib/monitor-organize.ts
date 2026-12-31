// organizar's rules (#967): where a panel goes, what restaurar gives back, and what the Hive pins by itself. Pure: the grid measures and the store
// keeps. An activity is named by its activityKey.
import { DEFAULT_MONITOR_VIEW, type MonitorPin, type MonitorView, withLayout } from './monitor-view.js';

/** Before that activity's panel, or after every one. A neighbour and not an index: the stored pins hold ones that are not shown. */
export type DropTarget = { before: string } | 'end';

/** `key`'s pin at `target`, in the stored order. */
export function movePin(pins: readonly MonitorPin[], key: string, target: DropTarget): readonly MonitorPin[] {
  const pin = pins.find(({ activity }) => activity === key);
  if (pin === undefined) return pins;
  const others = pins.filter((one) => one !== pin);
  const at = target === 'end' ? others.length : others.findIndex(({ activity }) => activity === target.before);
  return at < 0 ? pins : [...others.slice(0, at), pin, ...others.slice(at)];
}

/** One place back or forward among the panels shown; undefined at the ends. */
export function stepTarget(shown: readonly string[], key: string, step: -1 | 1): DropTarget | undefined {
  const at = shown.indexOf(key);
  const to = at + step;
  if (at < 0 || to < 0 || to >= shown.length) return undefined;
  const before = step === -1 ? shown[to] : shown.at(to + 1);
  return before === undefined ? 'end' : { before };
}

/** restaurar: every pin 1x1 in the order of `listed`, the ones not listed after them as they were, and the default columns. */
export function restoredLayout(view: MonitorView, listed: readonly string[]): MonitorView {
  const rank = ({ activity }: MonitorPin): number => (listed.includes(activity) ? listed.indexOf(activity) : listed.length);
  const pins = view.pins.map(({ activity }): MonitorPin => ({ activity, size: '1x1' })).sort((a, b) => rank(a) - rank(b));
  return withLayout(view, pins, DEFAULT_MONITOR_VIEW.columns);
}

/** The activities that need the user now and did not before. `before` undefined: the first list, which answers none. */
export function startedNeeding(before: ReadonlyMap<string, boolean> | undefined, now: ReadonlyMap<string, boolean>): readonly string[] {
  if (before === undefined) return [];
  return [...now].flatMap(([key, isNeeding]) => (isNeeding && before.get(key) !== true ? [key] : []));
}
