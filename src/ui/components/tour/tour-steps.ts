// The first-use tour's steps (#657, docs/agent/design/tour.hv.html): their order, the ones that move on by themselves once their action
// happened (the workspace saved, a source added, a task started, its activity open), and each one's copy. The copy is i18n keys kept here and nowhere else, so
// the design handoff, authoritative for it, swaps it in one place.
import type { SettingsInfo, State } from '../../../types';
import type { MessageKey } from '@/i18n';
import { TOUR_STEPS, type TourProgress, type TourStep } from '../../../view-state';

/** What the steps that advance by doing read: counted from the config and the State; isActivityOpen is App's, a task's activity picked. */
export interface TourFacts { workspaces: number; sources: number; startedTasks: number; isActivityOpen: boolean }

export const factsOf = (info: SettingsInfo, state: State | undefined, isActivityOpen: boolean): TourFacts => ({
  workspaces: info.config?.comb.workspaces.length ?? 0,
  sources: info.config?.comb.sources.length ?? 0,
  startedTasks: state?.activities.filter((activity) => activity.kind === 'task').length ?? 0,
  isActivityOpen,
});

const DONE_WHEN: Partial<Record<TourStep, (facts: TourFacts) => boolean>> = {
  workspace: (facts) => facts.workspaces > 0,
  source: (facts) => facts.sources > 0,
  start: (facts) => facts.startedTasks > 0,
  activity: (facts) => facts.isActivityOpen,
};

/** The step the tour shows: the first not seen whose action has not happened. None once it is done. */
export const currentStep = ({ seen, done }: TourProgress, facts: TourFacts): TourStep | undefined =>
  (done ? undefined : TOUR_STEPS.find((step) => !seen.includes(step) && DONE_WHEN[step]?.(facts) !== true));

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

/** A step's copy and its own buttons: `next` moves on by hand (the source step's skips the source); `skip`, when set, replaces "skip tour"
 *  (automation's "leave on yellow", which also ends the tour). A step without `next` moves on only by doing. */
export interface StepCopy { title: MessageKey; text: MessageKey[]; next?: MessageKey; skip?: MessageKey }

export const TOUR_COPY: Record<TourStep, StepCopy> = {
  tools: { title: 'tour.tools.title', text: ['tour.tools.text'], next: 'tour.next' },
  workspace: { title: 'tour.workspace.title', text: ['tour.workspace.text'] },
  source: { title: 'tour.source.title', text: ['tour.source.text'], next: 'tour.source.skip' },
  flow: { title: 'tour.flow.title', text: ['tour.flow.text'], next: 'tour.next' },
  start: { title: 'tour.start.title', text: ['tour.start.text'] },
  activity: { title: 'tour.activity.title', text: ['tour.activity.text', 'tour.activity.tabs'], next: 'tour.next' },
  automation: { title: 'tour.automation.title', text: ['tour.automation.text', 'tour.automation.rules'], next: 'tour.done', skip: 'tour.automation.keep' },
};
