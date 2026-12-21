import type { FieldValue, ItemField } from '../types.js';
import { type CustomFieldBody, memberName, recordOf, recordsOf, textOf } from './clickup-queries.js';
import type { ClickupEntry } from './clickup-structure.js';

// The kind table of the spec (#1253): what a ClickUp custom field is, reads as and writes as, and the days and instants of its dates. Pure

type Json = Record<string, unknown>;
/** What a write names by id: an option, a label, a person. */
export interface Choice { id: string; label: string }
/** One custom field as the panel shows it and its write names it. current: the people a users field holds now, for its { add, rem }. */
export interface CustomRead { field: ItemField; id: string; type: string; choices: Choice[]; current: Choice[] }

export const CHECKBOX: readonly string[] = ['true', 'false'];
const KINDS: Readonly<Record<string, ItemField['type']>> = {
  short_text: 'text', url: 'text', email: 'text', phone: 'text', text: 'longText', number: 'number', currency: 'number', date: 'datetime',
  drop_down: 'singleSelect', labels: 'multiSelect', checkbox: 'singleSelect', users: 'users',
};
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DIGITS = /^\d{1,14}$/;
const DAY_CLOCK = '04:00:00'; // where ClickUp puts a date with no time, in the user's timezone (probed 2026-12-20)
const SENT_AT = 'T12:00:00Z'; // a day is sent at noon, so no offset moves it to another day
const MS_PER_SECOND = 1000;

export const kindOf = (type: string): ItemField['type'] => (Object.hasOwn(KINDS, type) ? KINDS[type] : 'other'); // own keys only

const isZone = (zone: string): boolean => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).resolvedOptions().timeZone !== '';
  } catch {
    return false; // a RangeError: Intl does not know the name
  }
};

/** The user's timezone when Intl knows it, else the machine's. */
export const zoneOf = (timezone: string | undefined): string =>
  timezone !== undefined && isZone(timezone) ? timezone : Intl.DateTimeFormat().resolvedOptions().timeZone;

function partsIn(ms: number, zone: string): Record<string, string> {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(format.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}

/** A ClickUp date as the panel's value: a day, or a UTC ISO instant. hasTime is the due date's due_date_time; a custom date has no flag, so
 * 04:00:00.000 in the user's timezone reads as a day, as ClickUp writes one. A time of exactly 04:00 is read as a day too. */
export function dateValue(ms: number, zone: string, hasTime?: boolean): string {
  const p = partsIn(ms, zone);
  const isDay = hasTime === undefined ? `${p.hour}:${p.minute}:${p.second}` === DAY_CLOCK && ms % MS_PER_SECOND === 0 : !hasTime;
  return isDay ? `${p.year}-${p.month}-${p.day}` : new Date(ms).toISOString();
}

/** ClickUp's milliseconds, as a number or a string of digits. */
export function msOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  return typeof value === 'string' && DIGITS.test(value) ? Number(value) : undefined;
}

/** A day as ClickUp is sent it: noon of that day in the zone. */
export function msOfDay(day: string, zone: string): number {
  const noon = Date.parse(`${day}${SENT_AT}`);
  const p = partsIn(noon, zone);
  const offset = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - noon;
  return noon - offset;
}

/** A datetime value as ClickUp's milliseconds, and whether it carries a time. */
export const msOfValue = (value: string, zone: string): { ms: number; hasTime: boolean } =>
  ISO_DAY.test(value) ? { ms: msOfDay(value, zone), hasTime: false } : { ms: Date.parse(value), hasTime: true };

/** User objects as choices, by the name assignees are stored under. */
export const peopleOf = (value: unknown): Choice[] => recordsOf(value).flatMap((user) => {
  const label = memberName(user);
  return label === undefined || (typeof user.id !== 'number' && typeof user.id !== 'string') ? [] : [{ id: String(user.id), label }];
});

// First in ClickUp's order wins when two options share a label, as on Jira
function idOf(choices: readonly Choice[], label: string, field: string): string {
  const found = choices.find((c) => c.label === label);
  if (found === undefined) throw new Error(`"${field}" takes one of its options`);
  return found.id;
}

// A name two people share would write a guess, so it is refused
function accountOf(members: readonly Choice[], name: string): number {
  const ids = [...new Set(members.filter((m) => m.label === name).map((m) => m.id))];
  if (ids.length > 1) throw new Error(`"${name}" names more than one person`);
  if (ids.length === 0) throw new Error(`"${name}" cannot be assigned`);
  return Number(ids[0]);
}

/** The { add, rem } of a list of people: who is new, by a member's id, and who left, by their own. */
export function peopleDiff(members: readonly Choice[], current: readonly Choice[], wanted: readonly string[]): { add: number[]; rem: number[] } {
  const had = new Set(current.map((c) => c.label));
  const kept = new Set(wanted);
  return { add: wanted.filter((name) => !had.has(name)).map((name) => accountOf(members, name)), rem: current.filter((c) => !kept.has(c.label)).map((c) => Number(c.id)) };
}

function numberOf(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

// The text of a type the panel does not write: never a refusal, ClickUp's type name when nothing else reads
function otherText(value: unknown, type: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  const record = recordOf(value);
  const address = textOf(record?.formatted_address);
  if (address !== undefined) return address;
  if (typeof record?.percent_complete === 'number') return `${record.percent_complete}%`;
  const names = recordsOf(value).flatMap((o) => textOf(o.name) ?? []);
  return names.length > 0 ? names.join(', ') : type;
}

// A task answers a drop-down's orderindex, a write takes its id: both are read
function optionName(options: readonly Json[], value: unknown): string | null {
  const text = typeof value === 'number' || typeof value === 'string' ? String(value) : undefined;
  return textOf(options.find((o) => o.id === value || (typeof o.orderindex === 'number' && String(o.orderindex) === text))?.name) ?? null;
}

function shownValue(type: string, value: unknown, choices: readonly Choice[], options: readonly Json[], zone: string): FieldValue {
  switch (type) {
    case 'checkbox': return value === true || value === 'true' ? 'true' : 'false'; // false reads back as unset (probed)
    case 'drop_down': return optionName(options, value);
    case 'labels': return (Array.isArray(value) ? value : []).flatMap((id) => choices.find((c) => c.id === id)?.label ?? []);
    case 'users': return peopleOf(value).map((c) => c.label);
    case 'number': case 'currency': return numberOf(value);
    case 'date': {
      const ms = msOf(value);
      return ms === undefined ? null : dateValue(ms, zone);
    }
    case 'short_text': case 'text': case 'url': case 'email': case 'phone': return textOf(value) ?? null;
    default: return otherText(value, type);
  }
}

const choicesOf = (options: readonly Json[], key: 'name' | 'label'): Choice[] => options.flatMap((o) => {
  const [id, label] = [textOf(o.id), textOf(o[key])];
  return id === undefined || label === undefined ? [] : [{ id, label }];
});

function choicesFor(type: string, options: readonly Json[], members: readonly ClickupEntry[] | undefined): Choice[] {
  if (type === 'drop_down') return choicesOf(options, 'name');
  if (type === 'labels') return choicesOf(options, 'label');
  return type === 'users' ? (members ?? []).map((m) => ({ id: m.id, label: m.name })) : [];
}

/** One custom field of a task's answer, which carries the unset ones too; undefined without an id, a name or a type. members undefined:
 * ClickUp refused them to this user, so a users field is read-only. */
export function customRead(json: Json, zone: string, members: readonly ClickupEntry[] | undefined): CustomRead | undefined {
  const [id, name, type] = [textOf(json.id), textOf(json.name), textOf(json.type)];
  if (id === undefined || name === undefined || type === undefined) return undefined;
  const options = recordsOf(recordOf(json.type_config)?.options);
  const choices = choicesFor(type, options, members);
  const kind = kindOf(type);
  const isReadOnly = kind === 'other' || (type === 'users' && members === undefined);
  const listed = type === 'checkbox' ? [...CHECKBOX] : type === 'drop_down' || type === 'labels' || type === 'users' ? [...new Set(choices.map((c) => c.label))] : undefined;
  const field: ItemField = {
    name, type: kind, value: shownValue(type, json.value, choices, options, zone),
    ...(isReadOnly ? { readOnly: true as const } : {}),
    ...(listed === undefined || isReadOnly ? {} : { options: listed }),
    ...(json.required === true || type === 'checkbox' ? { isRequired: true as const } : {}), // a checkbox is never unset: no clear
    ...(type === 'date' ? { isTimeOptional: true as const } : {}),
  };
  return { field, id, type, choices, current: type === 'users' ? peopleOf(json.value) : [] };
}

const names = (value: FieldValue): string[] => (Array.isArray(value) ? value : []);

/** The body of one custom field's write, by type; null clears it. A refusal throws before any call. */
export function customBody(read: CustomRead, value: FieldValue, zone: string): CustomFieldBody | null {
  if (value === null || (Array.isArray(value) && value.length === 0)) return null;
  const { type, choices, current, field } = read;
  switch (type) {
    case 'drop_down': return { value: idOf(choices, String(value), field.name) };
    case 'labels': return { value: names(value).map((label) => idOf(choices, label, field.name)) }; // replaces the whole set
    case 'users': return { value: peopleDiff(choices, current, names(value)) };
    case 'checkbox': return { value: value === 'true' };
    case 'date': {
      const { ms, hasTime } = msOfValue(String(value), zone);
      return { value: ms, value_options: { time: hasTime } };
    }
    default: return { value }; // text and number, as checkValue answered them
  }
}
