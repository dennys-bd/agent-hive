// The automation's order on the page (#1394): what the card, the details and the menus share.
import { createContext } from 'react';
import type { EffectiveLimits, NextPicks, Task } from '../../types.js';
import { currentLanguage, t } from '../i18n.js';

/** Who put the task first or last in the whole order; undefined in the normal order. */
export const byYou = ({ priority }: Pick<Task, 'priority'>): string | undefined =>
  (priority === undefined ? undefined : t(priority > 0 ? 'priority.byYou.first' : 'priority.byYou.last'));

export interface PicksValue { picks: NextPicks; limits: EffectiveLimits }

/** The next picks and the limits in force their words name. Dashboard provides both from the server's stream; where nothing does, no task has a
 * place or a hold. */
export const PicksContext = createContext<PicksValue>({
  picks: { places: {}, holds: {} },
  limits: { signal: 'green', floor: { signal: 'green' }, signalRules: [], capRules: [], disabledRules: [], stageCaps: {}, stageCapRules: {} },
});

const ENGLISH = new Intl.PluralRules('en', { type: 'ordinal' });
const SUFFIX: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'st', two: 'nd', few: 'rd' };

/** A place as a word: 2nd, 11th; 2ª in Portuguese, where it speaks of a task. */
export const ordinal = (n: number): string => (currentLanguage() === 'pt' ? `${n}ª` : `${n}${SUFFIX[ENGLISH.select(n)] ?? 'th'}`);
