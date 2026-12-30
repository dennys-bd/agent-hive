// The automation's order on the page (#1394): what the card, the details and the menus share.
import type { Task } from '../../types.js';
import { t } from '../i18n.js';

/** Who put the task first or last in the whole order; undefined in the normal order. */
export const byYou = ({ priority }: Pick<Task, 'priority'>): string | undefined =>
  (priority === undefined ? undefined : t(priority > 0 ? 'priority.byYou.first' : 'priority.byYou.last'));
