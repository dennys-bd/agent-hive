// The first-use tour's steps (#657, docs/agent/design/tour.hv.html): their order, the ones that move on by themselves once their action
// happened (the workspace saved, a source added, a task started, its activity open), and each one's copy. The copy is i18n keys kept here and nowhere else, so
// the design handoff, authoritative for it, swaps it in one place.
import type { DevToolsInfo, SettingsInfo, State, TelemetryStatus } from '../../../types';
import type { MessageKey } from '@/i18n';
import { blockOf } from '@/lib/telemetry';
import { TOUR_STEPS, type TourProgress, type TourStep } from '../../../view-state';

/** What the steps read: counted from the config and the State; isActivityOpen is App's, a task's activity picked; isTelemetryAnswered (#761) the
 *  tour's own. `flows` and `firstStage` (#368)
 *  say whether the flow step still picks, and where a first task starts. */
export interface TourFacts { workspaces: number; sources: number; flows: number; firstStage: string; startedTasks: number; isActivityOpen: boolean; isTelemetryAnswered?: boolean }

export const factsOf = (info: SettingsInfo, state: State | undefined, isActivityOpen: boolean): TourFacts => ({
  workspaces: info.config?.comb.workspaces.length ?? 0,
  sources: info.config?.comb.sources.length ?? 0,
  flows: info.config?.comb.flows.length ?? 0,
  firstStage: info.config?.comb.flows[0]?.stages[0]?.name ?? '',
  startedTasks: state?.activities.filter((activity) => activity.kind === 'task').length ?? 0,
  isActivityOpen,
});

const DONE_WHEN: Partial<Record<TourStep, (facts: TourFacts) => boolean>> = {
  workspace: (facts) => facts.workspaces > 0,
  source: (facts) => facts.sources > 0,
  start: (facts) => facts.startedTasks > 0,
  activity: (facts) => facts.isActivityOpen,
  telemetry: (facts) => facts.isTelemetryAnswered === true,
};

/** Which tour the window is in (#937): the first one; new, when only steps added after it was done are left; replay, asked for in Settings. */
export type TourMode = 'first' | 'new' | 'replay';

export const modeOf = ({ done }: TourProgress): TourMode => (done ? 'new' : 'first');

// The Developer Tools step shows while the permission is missing or waits for a reopen. A home that had it and lost it gets the tip, which
// says so, and not a step new in the tour
function hasDevToolsStep(devTools: DevToolsInfo, mode: TourMode): boolean {
  if (!devTools.supported || (devTools.status !== 'notAllowed' && devTools.status !== 'reopen')) return false;
  return mode !== 'new' || devTools.losses === 0;
}

/** The steps this machine shows, which the "N of M" counts. The telemetry question (#761) is the first tour's and its replay's: a home that had
 *  finished the tour is not asked, and where telemetry is blocked there is nothing to ask. */
export const stepsFor = (devTools: DevToolsInfo, telemetry: TelemetryStatus, mode: TourMode): TourStep[] => TOUR_STEPS.filter((step) => {
  if (step === 'devtools') return hasDevToolsStep(devTools, mode);
  return step !== 'telemetry' || (mode !== 'new' && blockOf(telemetry) === undefined);
});

/** The step the tour shows: the first of `steps` not seen, and in a first tour whose action has not happened. */
export const currentStep = (progress: TourProgress, steps: readonly TourStep[], facts: TourFacts): TourStep | undefined =>
  steps.find((step) => !progress.seen.includes(step) && (progress.done || DONE_WHEN[step]?.(facts) !== true));

/** Whether the flow step picks a template (#368): in a first tour, while the Comb has the one flow the boot wrote and no task started in it. Any
 *  other time it only shows the flow: replacing one in use is Settings', which asks where its tasks go. */
export const picksFlow = (facts: TourFacts, mode: TourMode): boolean => mode === 'first' && facts.flows === 1 && facts.startedTasks === 0;

/** Finished or skipped: every step seen, the ones this machine does not show included. */
export const FINISHED: TourProgress = { seen: TOUR_STEPS, done: true };

/** The progress once the tour is on `step`: every step before it seen, so one passed by doing never shows again. */
export const reached = (progress: TourProgress, step: TourStep): TourProgress =>
  ({ ...progress, seen: TOUR_STEPS.filter((other, index) => index < TOUR_STEPS.indexOf(step) || progress.seen.includes(other)) });

/** The progress once `step` is left by its button. The last one finishes the tour. */
export function passed(progress: TourProgress, step: TourStep): TourProgress {
  const next = TOUR_STEPS[TOUR_STEPS.indexOf(step) + 1];
  return next === undefined ? FINISHED : reached(progress, next);
}

/** A replay's step: the one asked for, or the next `steps` still has when it went, as the Developer Tools one does once allowed. */
export const replayStep = (step: TourStep, steps: readonly TourStep[]): TourStep | undefined =>
  steps.find((other) => TOUR_STEPS.indexOf(other) >= TOUR_STEPS.indexOf(step));

/** A step's copy and its own buttons: `next` moves on by hand (the source step's skips the source); `skip`, when set, replaces "skip tour"
 *  (automation's "leave on yellow", which also ends the tour). A step without `next` moves on only by doing. */
export interface StepCopy { title: MessageKey; text: MessageKey[]; next?: MessageKey; skip?: MessageKey }

export const TOUR_COPY: Record<TourStep, StepCopy> = {
  tools: { title: 'tour.tools.title', text: ['tour.tools.text'], next: 'tour.next' },
  devtools: { title: 'devTools.title', text: [], next: 'tour.next' }, // its body is DevToolsCard's
  workspace: { title: 'tour.workspace.title', text: ['tour.workspace.text'] },
  source: { title: 'tour.source.title', text: ['tour.source.text'], next: 'tour.source.skip' },
  flow: { title: 'tour.flow.title', text: ['tour.flow.text'], next: 'tour.next' },
  start: { title: 'tour.start.title', text: ['tour.start.text'] },
  activity: { title: 'tour.activity.title', text: ['tour.activity.text', 'tour.activity.tabs'], next: 'tour.next' },
  telemetry: { title: 'tour.telemetry.title', text: ['tour.telemetry.text'] },
  automation: { title: 'tour.automation.title', text: ['tour.automation.text', 'tour.automation.rules'], next: 'tour.done', skip: 'tour.automation.keep' },
};
