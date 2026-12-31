// The monitor's left sidebar (#969), its rules alone: how far a section's edge goes, which workspace an activity is under, what its row says.
import { type Activity, isTask } from '@/lib/activities';
import type { MonitorSection } from '@/lib/monitor-view';
import { STATUS_DOT, type TaskState, urgencyIndex } from '@/lib/status';
import { SECTION_MAX, SECTION_MIN } from '@/lib/tasks-sidebar';
import { statusText, t } from '@/i18n';

/** The last open section's smallest height: it takes what the others leave. */
export const LAST_MIN = 200;
/** One arrow key on an edge. */
export const EDGE_STEP = 16;

/** An open section as it is drawn, its edge included, in px. */
export interface MeasuredSection { id: MonitorSection; height: number }

/** The largest height `id` can take: only what the last open section has above its minimum is there to give, so no other section shrinks. */
export function maxHeight(open: readonly MeasuredSection[], id: MonitorSection): number {
  const own = open.find((section) => section.id === id)?.height ?? 0;
  return Math.min(SECTION_MAX, own + Math.max(0, (open.at(-1)?.height ?? 0) - LAST_MIN));
}

/** Every open section's height but the last one's, once `id` is asked to be `wanted` tall. The others keep the height they were drawn at, so the
 * edge stays under the pointer. */
export function resized(open: readonly MeasuredSection[], id: MonitorSection, wanted: number): readonly MeasuredSection[] {
  const height = Math.max(SECTION_MIN, Math.min(maxHeight(open, id), Math.round(wanted)));
  return open.slice(0, -1).map((section) => (section.id === id ? { id, height } : section));
}

export interface WorkspaceActivities { workspace: string; activities: readonly Activity[] }

/** The activities under the workspace each runs in, in the order the workspaces first appear: activitiesOf lists every workspace's local
 * activity first, in the config's order, so that is the groups' order too. */
export function byWorkspace(activities: readonly Activity[]): readonly WorkspaceActivities[] {
  const names = [...new Set(activities.map((entry) => entry.activity.workspace))];
  return names.map((workspace) => ({ workspace, activities: activities.filter((entry) => entry.activity.workspace === workspace) }));
}

/** dot: its background class. An open PR (#1268) is no status, so the row says it apart. */
export interface RowStatus { text: string; dot: string; isPrOpen: boolean }

function plainStatus(status: TaskState, isSleeping: boolean): Omit<RowStatus, 'isPrOpen'> {
  const text = status === 'empty' ? t(isSleeping ? 'session.sleeping' : 'detail.stopped') : statusText(status);
  return { text, dot: STATUS_DOT[status] };
}

/** What an activity's row says (#969), in the activities view's words. */
export function rowStatus(activity: Activity): RowStatus {
  const isSleeping = activity.sleeping === true;
  if (!isTask(activity)) {
    const [worst = 'empty'] = activity.sessions.map((session) => session.status).sort((a, b) => urgencyIndex(a) - urgencyIndex(b));
    return { ...plainStatus(worst, isSleeping), isPrOpen: false };
  }
  const { status, word } = activity;
  const isPrOpen = activity.isPrOpen === true;
  if (word === undefined || isPrOpen) return { ...plainStatus(status, isSleeping), isPrOpen };
  return { text: isSleeping ? `${word.text} · ${t('session.sleeping')}` : word.text, dot: word.dot ?? STATUS_DOT[status], isPrOpen };
}
