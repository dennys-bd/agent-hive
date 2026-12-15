// The first-use tour's progress (#657, #937): the steps seen and whether it was finished or skipped, per viewer in the view state (#484),
// never a setting. Only a new home's boot starts it.
import { type TourProgress, tourProgressOf } from '../../view-state.js';
import { readView, writeView } from './view-state.js';

export const readTour = (): TourProgress => tourProgressOf(readView('tour'));

export const writeTour = (progress: TourProgress): void => writeView('tour', progress);
