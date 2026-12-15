// The first-use tour's progress (#657, #937): the steps seen and whether it was finished or skipped, per viewer in the view state (#484),
// never a setting. Only a new home's boot starts it. Beside it, the Developer Tools tip's dismissals (#937).
import { type TourProgress, tourProgressOf } from '../../view-state.js';
import { readView, writeView } from './view-state.js';

export const readTour = (): TourProgress => tourProgressOf(readView('tour'));

export const writeTour = (progress: TourProgress): void => writeView('tour', progress);

const dismissals = (): Record<string, unknown> => {
  const value = readView('devToolsTip');
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : {};
};

/** How many losses the app had when its tip was dismissed; anything but that number means never. */
export const tipDismissedAt = (appId: string): unknown => dismissals()[appId];

/** "Don't show again" until the app loses the permission once more. */
export const dismissTip = (appId: string, losses: number): void => writeView('devToolsTip', { ...dismissals(), [appId]: losses });
