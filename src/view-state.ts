// The dashboard's view state (#484): its per-viewer UI state (layouts, sizes, stage filters, the last workspace, each workspace's view of the
// Activities tab #779, each native view's grouping and columns #756, the base each file's changes compare against #668, the pinned
// repositories #757, the files tree's show hidden files #947, the flowchart's loops toggle, zoom and pan #909, the repository lists' column widths #59, a benchmark run's don't-ask-again #469, the tasks sidebar's open sections and heights #572, the first-use tour's step #657), kept in the Hive's home and read and written through GET /view-state and
// POST /view-state/:key. Not a setting and not the orchestrator's State. Pure, no Node import: the UI imports it through a relative path, so nothing from node:fs reaches the bundle.
export const VIEW_KEYS = ['dockLayout', 'stageFilters', 'centerLayouts', 'consoleHeight', 'splitEdge', 'lastWorkspace', 'activitiesView', 'projectViews', 'changesBase', 'repositories', 'filesShowHidden', 'flowView', 'repoLists', 'runNoAsk', 'tasksSidebar', 'tour'] as const;
export type ViewKey = (typeof VIEW_KEYS)[number];
/** Values are opaque here: each UI module parses its own. */
export type ViewState = Partial<Record<ViewKey, unknown>>;
/** What one key's value may serialise to (256 KiB): far above any layout, far below express.json's limit. */
export const VIEW_VALUE_MAX_BYTES = 262_144;

export const isViewKey = (value: unknown): value is ViewKey => VIEW_KEYS.some((key) => key === value);

/** The first-use tour's steps (#657), in order: the boot starts a new home's tour on the first, the UI walks the rest. */
export const TOUR_STEPS = ['tools', 'workspace', 'source', 'flow', 'start', 'activity', 'automation'] as const;
export type TourStep = (typeof TOUR_STEPS)[number];
