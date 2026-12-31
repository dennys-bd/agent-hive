// What a monitor's panel says of its activity (#964): a chip per session and terminal, the one it shows, its status and its time. Pure and
// derived from the Activity the dock already has, like activity-home.ts; only the user's pick is stored (monitor-view.ts).
import { workersIn } from '../../activities.js';
import { taskTotals } from '../../record-kit.js';
import { identityOf, type SessionIdentity } from '../../session-name.js';
import { type LiveRun, runIdentity } from '../../task-runs.js';
import type { Session, Worker } from '../../types.js';
import { terminalName } from '@/components/TerminalLines';
import { t } from '@/i18n';
import type { Activity, KeptTerminal, SleepingRun, TaskActivity } from '@/lib/activities';
import { relativeTime } from '@/lib/home';
import type { ShownSession } from '@/lib/monitor-view';
import { type TaskState, urgencyIndex } from '@/lib/status';
import { compact } from '@/lib/usage';

/** One session or terminal of the activity. ptyId and run come together: absent on a kept session whose run is gone. */
export interface PanelChip {
  key: string; // the session's id, else the pty's
  who?: SessionIdentity; // absent on a terminal
  label?: string; // a terminal's name
  shown: ShownSession; // what picking it stores
  ptyId?: string; // the pty to attach
  run?: LiveRun; // live or sleeping, what the terminal's tab is built from
  isAsleep: boolean; // the run ended; never read from the status word, since a run held for approval reads sleeping and is live (#663)
  lastUsedAt?: string; // its session's (#966); absent on a terminal and on a session with no id or no date
}

const MINUTE_MS = 60_000;

// A captured session runs in its terminal's pty (#696)
const ptyOf = (run: LiveRun): string => run.terminalId ?? run.ptyId;

interface Held { session?: Session; run?: LiveRun }

// Every kept session, oldest first, then the live ones not kept yet: a task's `sessions` is already so (#614)
function heldOf(activity: Activity): Held[] {
  if (activity.kind === 'task') return activity.sessions;
  return [...activity.kept, ...activity.sessions.filter(({ run }) => !activity.kept.some((k) => k.run?.ptyId === run.ptyId))];
}

const usedAt = (session: Session | undefined): Pick<PanelChip, 'lastUsedAt'> =>
  (session === undefined || session.lastUsedAt === '' ? {} : { lastUsedAt: session.lastUsedAt });

function runChip(run: LiveRun, session: Session | undefined, isAsleep: boolean): PanelChip {
  const who = session === undefined ? runIdentity(run) : identityOf(session);
  const ptyId = ptyOf(run);
  return { key: who.id ?? ptyId, who, shown: { ptyId, ...(who.id === undefined ? {} : { sessionId: who.id }) }, ptyId, run, isAsleep, ...usedAt(session) };
}

function sessionChips({ session, run }: Held, slept: readonly SleepingRun[]): PanelChip[] {
  if (run !== undefined) return [runChip(run, session, false)];
  if (session === undefined) return [];
  const last = slept.filter((s) => s.sessionId === session.id).at(-1);
  if (last !== undefined) return [runChip(last.run, session, true)];
  return [{ key: session.id, who: identityOf(session), shown: { sessionId: session.id }, isAsleep: true, ...usedAt(session) }];
}

const terminalChip = (terminal: KeptTerminal): PanelChip => ({
  key: terminal.terminalId, label: terminalName(terminal), shown: { ptyId: terminal.terminalId }, ptyId: terminal.terminalId,
  run: { ptyId: terminal.terminalId, label: terminal.label, kind: 'terminal' }, isAsleep: terminal.asleep,
});

/** The activity's sessions, the runs that slept before their session had an id (#931), then its terminals. The order never follows the status,
 * so no chip jumps. A terminal running one of these sessions has no chip of its own: the session's attaches to it (#347). */
export function panelChips(activity: Activity): PanelChip[] {
  const slept = activity.slept ?? [];
  return [
    ...heldOf(activity).flatMap((held) => sessionChips(held, slept)),
    ...slept.filter((s) => s.sessionId === undefined && s.run.kind !== 'terminal').map((s) => runChip(s.run, undefined, true)),
    ...(activity.terminals ?? []).filter((terminal) => terminal.runId === undefined).map(terminalChip),
  ];
}

const keptSessions = (activity: Activity): Session[] => heldOf(activity).flatMap(({ session }) => session ?? []);

// Not by urgency: a change of status would swap the terminal under the user's typing
function defaultChip(activity: Activity, chips: readonly PanelChip[]): PanelChip | undefined {
  const live = activity.runs.flatMap((run) => chips.find((chip) => !chip.isAsleep && chip.ptyId === ptyOf(run)) ?? []).at(0);
  if (live !== undefined) return live;
  const last = [...keptSessions(activity)].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)).at(0);
  return chips.find((chip) => chip.key === last?.id) ?? chips.at(0);
}

/** The chip the panel shows: the stored pick by its session first, since a continue gives it a new pty, then by its pty; one that is gone, or
 * none, gives the first live run, else the session used last, else the first chip. Undefined only with no chip. */
export function shownChip(activity: Activity, chips: readonly PanelChip[], stored?: ShownSession): PanelChip | undefined {
  const bySession = stored?.sessionId === undefined ? undefined : chips.find((chip) => chip.shown.sessionId === stored.sessionId);
  const byPty = stored?.ptyId === undefined ? undefined : chips.find((chip) => chip.ptyId === stored.ptyId);
  return bySession ?? byPty ?? defaultChip(activity, chips);
}

/** A task's own state; a local activity has none, so its most urgent session's. */
export function panelStatus(activity: Activity): TaskState {
  if (activity.kind === 'task') return activity.status;
  return activity.sessions.map(({ status }) => status).sort((a, b) => urgencyIndex(a) - urgencyIndex(b)).at(0) ?? 'empty';
}

function waitingTime(activity: TaskActivity, workers: Worker[], now: number): string | undefined {
  const since = workersIn(workers, activity.activity.id).flatMap((worker) => (worker.status === 'waiting' && worker.waitingSince !== undefined ? [worker.waitingSince] : []));
  const oldest = since.sort().at(0);
  return oldest === undefined ? undefined : t('home.minutes', { n: Math.max(0, Math.floor((now - Date.parse(oldest)) / MINUTE_MS)) });
}

/** How long it waits for the user, when it was last used if it sleeps, else the time worked as the sidebar's row counts it (#248). None for a
 * local activity, whose row shows its branch. */
export function panelTime(activity: Activity, workers: Worker[], now: number): string | undefined {
  if (activity.kind === 'local') return undefined;
  if (activity.status === 'waiting') return waitingTime(activity, workers, now);
  if (activity.sleeping) {
    const last = keptSessions(activity).map((session) => session.lastUsedAt).filter((at) => at !== '').sort().at(-1);
    return last === undefined ? undefined : relativeTime(last, now);
  }
  const total = taskTotals({ workers, activities: [activity.activity], activityRecords: activity.records }, activity.task, now);
  return compact(total.ms - total.waitingMs);
}

/** The sleeping bar's text (#966). When a run slept is not recorded, so it goes by its session's last use. */
export function sleepingFor({ lastUsedAt }: PanelChip, now: number): string {
  if (lastUsedAt === undefined || now - Date.parse(lastUsedAt) < MINUTE_MS) return t('session.sleeping');
  const time = relativeTime(lastUsedAt, now);
  return time === t('home.yesterday') ? t('monitor.panel.sleepingSinceYesterday') : t('monitor.panel.sleepingFor', { time });
}
