import type { FieldValue } from '../../types.js';

/** The date and time inputs' texts (#1253): `YYYY-MM-DD` and `HH:mm`, '' when empty. */
export interface DateTimeParts { date: string; time: string }
export type Incomplete = 'needsDate' | 'needsTime';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EMPTY: DateTimeParts = { date: '', time: '' };
const MINUTES_PER_HOUR = 60;
const pad = (n: number): string => String(n).padStart(2, '0');

/** A value as the inputs show it: a day keeps its date and no time, never shifted by a timezone; an instant reads in local time. */
export function partsOf(value: FieldValue): DateTimeParts {
  if (typeof value !== 'string') return EMPTY;
  if (DAY.test(value)) return { date: value, time: '' };
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return EMPTY;
  return { date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
}

/** The cell's text: the day alone, or the local date and time. */
export function shownOf(value: FieldValue): string {
  const { date, time } = partsOf(value);
  return time === '' ? date : `${date} ${time}`;
}

/** The inputs as an instant with the offset that local date has, not today's: a date across a change of clocks takes its own. */
export function instantOf(date: string, time: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const offset = -new Date(year, month - 1, day, hour, minute).getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${date}T${time}:00${sign}${pad(Math.floor(abs / MINUTES_PER_HOUR))}:${pad(abs % MINUTES_PER_HOUR)}`;
}

/** What the inputs write, or what is missing. isHalfTyped: the time input holds a part of a time, which it reports as ''. */
// biome-ignore lint/suspicious/noShadowRestrictedNames: the name is the module's interface (#1253)
export function valueOf(parts: DateTimeParts, rules: { isTimeOptional: boolean; isRequired: boolean; isHalfTyped: boolean }): { value: FieldValue } | { missing: Incomplete } {
  if (rules.isHalfTyped) return { missing: 'needsTime' };
  if (parts.date === '') return parts.time === '' && !rules.isRequired ? { value: null } : { missing: 'needsDate' };
  if (parts.time === '') return rules.isTimeOptional ? { value: parts.date } : { missing: 'needsTime' };
  return { value: instantOf(parts.date, parts.time) };
}
