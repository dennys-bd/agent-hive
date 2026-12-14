// The first-use tour's progress (#657): the step reached, or done once skipped or finished, per viewer in the view state (#484), never a
// setting. Only a new home's boot writes the first step; done, unset and anything unreadable all read as no tour.
import { TOUR_STEPS, type TourStep } from '../../view-state.js';
import { readView, writeView } from './view-state.js';

export type TourState = { step: TourStep } | { done: true };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStep = (value: unknown): value is TourStep => TOUR_STEPS.some((step) => step === value);

/** The step a stored value holds; undefined for done and for anything else. */
export const tourStepOf = (value: unknown): TourStep | undefined => (isRecord(value) && isStep(value.step) ? value.step : undefined);

export const readTourStep = (): TourStep | undefined => tourStepOf(readView('tour'));

export const writeTour = (state: TourState): void => writeView('tour', state);
