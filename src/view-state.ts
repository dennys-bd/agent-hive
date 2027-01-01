// The dashboard's view state (#484): its per-viewer UI state (layouts, sizes, stage filters, the last workspace, each workspace's view of the
// Activities tab #779, each native view's grouping and columns #756, the base each file's changes compare against #668, the pinned
// repositories #757, the files tree's show hidden files #947, the flowchart's loops toggle, zoom and pan #909, the repository lists' column widths #59, a benchmark run's don't-ask-again #469, the tasks sidebar's open sections and heights #572, the first-use tour's progress #657, #937, the Developer Tools tip's dismissals #937, the plugins view's margin and mode #1233, the monitor's pins, filter, columns, shown sessions and sections #963, the workspaces whose offer to ask the agent is open #1410), kept in the Hive's home and read and written through GET /view-state and
// POST /view-state/:key. Not a setting and not the orchestrator's State. Pure, no Node import: the UI imports it through a relative path, so nothing from node:fs reaches the bundle.
export const VIEW_KEYS = ['dockLayout', 'stageFilters', 'centerLayouts', 'consoleHeight', 'splitEdge', 'lastWorkspace', 'activitiesView', 'projectViews', 'changesBase', 'repositories', 'filesShowHidden', 'flowView', 'repoLists', 'runNoAsk', 'tasksSidebar', 'tour', 'devToolsTip', 'pluginsView', 'monitor', 'proposalOffers'] as const;
export type ViewKey = (typeof VIEW_KEYS)[number];
/** Values are opaque here: each UI module parses its own. */
export type ViewState = Partial<Record<ViewKey, unknown>>;
/** What one key's value may serialise to (256 KiB): far above any layout, far below express.json's limit. */
export const VIEW_VALUE_MAX_BYTES = 262_144;

export const isViewKey = (value: unknown): value is ViewKey => VIEW_KEYS.some((key) => key === value);

/** The first-use tour's steps (#657), in order. devtools (#937) shows only on macOS, while the permission is missing;
 *  telemetry (#761) only where the Hive can send it. */
export const TOUR_STEPS = ['tools', 'devtools', 'workspace', 'source', 'flow', 'start', 'activity', 'telemetry', 'automation'] as const;
export type TourStep = (typeof TOUR_STEPS)[number];
/** The steps of #657: what a home from before per-step progress (#937) counts as seen. A step added later is never added here. */
export const FIRST_TOUR_STEPS: readonly TourStep[] = ['tools', 'workspace', 'source', 'flow', 'start', 'activity', 'automation'];
/** The tour's progress (#937). done: finished or skipped; a step unseen after that was added later and shows alone. */
export interface TourProgress { seen: readonly TourStep[]; done: boolean }
/** What a new home's boot writes: the first tour, from its first step. */
export const NEW_TOUR: TourProgress = { seen: [], done: false };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The progress a stored value holds. A home with none (never started, or finished or skipped under #657) has seen that tour's steps, and one
 *  left on a #657 step has seen the ones before it; anything unreadable reads as none. The next write stores the new shape. */
export function tourProgressOf(value: unknown): TourProgress {
  if (isRecord(value) && Array.isArray(value.seen) && typeof value.done === 'boolean') {
    const { seen, done } = value;
    return { seen: TOUR_STEPS.filter((step) => seen.includes(step)), done };
  }
  const reached = isRecord(value) ? FIRST_TOUR_STEPS.indexOf(value.step as TourStep) : -1;
  return reached === -1 ? { seen: FIRST_TOUR_STEPS, done: true } : { seen: FIRST_TOUR_STEPS.slice(0, reached), done: false };
}
