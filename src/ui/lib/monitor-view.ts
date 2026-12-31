// What the monitor keeps between openings (#963): its pins, filter, columns, the session each panel shows, "pin by itself" and the left sidebar's
// sections, one value in the view state (#484), never a setting. An activity is named by its activityKey. Entries of an activity no longer listed
// stay: pruning would wipe every pin at boot, before the first state arrives; the readers skip them. The focus is monitor-focus.ts's, never stored.
import { useSyncExternalStore } from 'react';
import type { OperationId } from '../../types.js';
import { readView, writeView } from './view-state.js';

export type MonitorFilter = 'pinned' | 'active' | 'needsYou';
/** Columns x rows. */
export type PanelSize = '1x1' | '2x1' | '1x2' | '2x2';
export type MonitorColumns = 2 | 3 | 4;
export type MonitorSection = 'machine' | 'daemon' | 'activities';
/** activity: its activityKey. The array's order is the grid's. */
export interface MonitorPin { activity: string; size: PanelSize }
/** At least one id (#964). Both when both are known: the session's survives a sleep and a continue, the pty's covers a terminal, which has no
 * session; a kept session whose run is gone has no pty. */
export interface ShownSession { ptyId?: string; sessionId?: string }
/** height: px; absent, its content's. */
export interface SectionView { isOpen: boolean; height?: number }
export interface MonitorView {
  pins: readonly MonitorPin[];
  filter: MonitorFilter;
  columns: MonitorColumns;
  shown: Readonly<Record<string, ShownSession>>; // by activityKey, pinned or not: the active filter shows panels that are not
  autoPin: boolean;
  sections: Readonly<Record<MonitorSection, SectionView>>;
  collapsedWorkspaces: readonly string[]; // the sidebar's closed groups, by name (#969); a removed workspace's stays, as a gone activity's pin does
}

const OPEN: SectionView = { isOpen: true };
export const DEFAULT_MONITOR_VIEW: MonitorView = {
  pins: [], filter: 'pinned', columns: 3, shown: {}, autoPin: false, sections: { machine: OPEN, daemon: OPEN, activities: OPEN }, collapsedWorkspaces: [],
};

// Every operation returns the same view when nothing changes, so updateMonitorView writes and renders nothing
const isPinned = (view: MonitorView, activity: string): boolean => view.pins.some((pin) => pin.activity === activity);

export const withPin = (view: MonitorView, activity: string): MonitorView =>
  (isPinned(view, activity) ? view : { ...view, pins: [...view.pins, { activity, size: '1x1' }] });

/** Its `shown` entry stays: pinned again, or shown by another filter, it opens on the same session. */
export const withoutPin = (view: MonitorView, activity: string): MonitorView =>
  (isPinned(view, activity) ? { ...view, pins: view.pins.filter((pin) => pin.activity !== activity) } : view);

export const withSize = (view: MonitorView, activity: string, size: PanelSize): MonitorView =>
  (view.pins.some((pin) => pin.activity === activity && pin.size !== size)
    ? { ...view, pins: view.pins.map((pin) => (pin.activity === activity ? { ...pin, size } : pin)) }
    : view);

export const withFilter = (view: MonitorView, filter: MonitorFilter): MonitorView => (view.filter === filter ? view : { ...view, filter });

/** Each filter's key (#965), in the header's order. */
export const FILTER_SHORTCUTS: ReadonlyArray<[MonitorFilter, OperationId]> = [['pinned', 'monitorPinned'], ['active', 'monitorActive'], ['needsYou', 'monitorNeedsYou']];

export const withAutoPin = (view: MonitorView, isOn: boolean): MonitorView => (view.autoPin === isOn ? view : { ...view, autoPin: isOn });

export function withShown(view: MonitorView, activity: string, session: ShownSession): MonitorView {
  const before = view.shown[activity];
  const isSame = before !== undefined && before.ptyId === session.ptyId && before.sessionId === session.sessionId;
  return isSame ? view : { ...view, shown: { ...view.shown, [activity]: session } };
}

const isSamePins = (a: readonly MonitorPin[], b: readonly MonitorPin[]): boolean =>
  a.length === b.length && a.every((pin, i) => pin.activity === b[i].activity && pin.size === b[i].size);

/** The order, the sizes and the columns at once: what arranging the grid ends with. */
export const withLayout = (view: MonitorView, pins: readonly MonitorPin[], columns: MonitorColumns): MonitorView =>
  (view.columns === columns && isSamePins(view.pins, pins) ? view : { ...view, pins, columns });

export function withSection(view: MonitorView, section: MonitorSection, change: Partial<SectionView>): MonitorView {
  const before = view.sections[section];
  const next = { ...before, ...change };
  return next.isOpen === before.isOpen && next.height === before.height ? view : { ...view, sections: { ...view.sections, [section]: next } };
}

export function withWorkspaceOpen(view: MonitorView, workspace: string, isOpen: boolean): MonitorView {
  const { collapsedWorkspaces } = view;
  if (collapsedWorkspaces.includes(workspace) !== isOpen) return view;
  return { ...view, collapsedWorkspaces: isOpen ? collapsedWorkspaces.filter((name) => name !== workspace) : [...collapsedWorkspaces, workspace] };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isName = (value: unknown): value is string => typeof value === 'string' && value !== '';
// Each parser answers undefined for a malformed value
type Parser<T> = (value: unknown) => T | undefined;
const oneOf = <T>(values: readonly T[]): Parser<T> => (value) => values.find((known) => known === value);
// A field a later version adds is missing from an older value: it takes its own default, so the pins are kept
const field = <T>(value: unknown, fallback: T, parse: Parser<T>): T | undefined => (value === undefined ? fallback : parse(value));

const parseFilter = oneOf<MonitorFilter>(['pinned', 'active', 'needsYou']);
const parseSize = oneOf<PanelSize>(['1x1', '2x1', '1x2', '2x2']);
const parseColumns = oneOf<MonitorColumns>([2, 3, 4]);
const parseFlag = oneOf<boolean>([true, false]);

function parsePin(value: unknown): MonitorPin | undefined {
  if (!isRecord(value)) return undefined;
  const { activity } = value;
  const size = parseSize(value.size);
  return isName(activity) && size !== undefined ? { activity, size } : undefined;
}

function parsePins(value: unknown): MonitorPin[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const pins = value.flatMap((entry) => parsePin(entry) ?? []);
  const isUnique = new Set(pins.map((pin) => pin.activity)).size === pins.length;
  return pins.length === value.length && isUnique ? pins : undefined;
}

// Absent, or a name: an id present and malformed refuses the entry
const isIdOrNone = (value: unknown): value is string | undefined => value === undefined || isName(value);

function parseSession(value: unknown): ShownSession | undefined {
  if (!isRecord(value)) return undefined;
  const { ptyId, sessionId } = value;
  if (!isIdOrNone(ptyId) || !isIdOrNone(sessionId)) return undefined;
  if (ptyId === undefined && sessionId === undefined) return undefined;
  return { ...(ptyId === undefined ? {} : { ptyId }), ...(sessionId === undefined ? {} : { sessionId }) };
}

function parseShown(value: unknown): Record<string, ShownSession> | undefined {
  if (!isRecord(value)) return undefined;
  const stored = Object.entries(value);
  const entries = stored.flatMap(([activity, entry]) => {
    const session = parseSession(entry);
    return session === undefined ? [] : [[activity, session] as const];
  });
  return entries.length === stored.length ? Object.fromEntries(entries) : undefined;
}

// The height is not clamped here, so a change of bounds never costs the pins: the sidebar clamps when it draws
function parseSection(value: unknown): SectionView | undefined {
  if (!isRecord(value)) return undefined;
  const { isOpen, height } = value;
  if (typeof isOpen !== 'boolean') return undefined;
  if (height === undefined) return { isOpen };
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? { isOpen, height } : undefined;
}

function parseSections(value: unknown): MonitorView['sections'] | undefined {
  if (!isRecord(value)) return undefined;
  const machine = field(value.machine, OPEN, parseSection);
  const daemon = field(value.daemon, OPEN, parseSection);
  const activities = field(value.activities, OPEN, parseSection);
  return machine && daemon && activities ? { machine, daemon, activities } : undefined;
}

const parseNames: Parser<string[]> = (value) => (Array.isArray(value) && value.every(isName) ? value : undefined);

/** A stored value rebuilt from the known keys only; the defaults whole when it is no plain object or a field present is malformed. */
export function parseMonitorView(value: unknown): MonitorView {
  if (!isRecord(value)) return DEFAULT_MONITOR_VIEW;
  const defaults = DEFAULT_MONITOR_VIEW;
  const pins = field(value.pins, defaults.pins, parsePins);
  const filter = field(value.filter, defaults.filter, parseFilter);
  const columns = field(value.columns, defaults.columns, parseColumns);
  const shown = field(value.shown, defaults.shown, parseShown);
  const autoPin = field(value.autoPin, defaults.autoPin, parseFlag);
  const sections = field(value.sections, defaults.sections, parseSections);
  const collapsedWorkspaces = field(value.collapsedWorkspaces, defaults.collapsedWorkspaces, parseNames);
  return pins && filter && columns && shown && autoPin !== undefined && sections && collapsedWorkspaces
    ? { pins, filter, columns, shown, autoPin, sections, collapsedWorkspaces } : defaults;
}

// The view state's snapshot is the one copy: the parse is kept by the raw value's identity, so useSyncExternalStore gets a stable object
let parsed: { raw: unknown; view: MonitorView } = { raw: undefined, view: DEFAULT_MONITOR_VIEW };

/** The view as stored, without organizar's draft (#967). */
export function readStoredMonitorView(): MonitorView {
  const raw = readView('monitor');
  if (raw !== parsed.raw) parsed = { raw, view: parseMonitorView(raw) };
  return parsed.view;
}

/** What organizar changes and only concluir keeps (#967). */
export type MonitorLayout = Pick<MonitorView, 'pins' | 'columns' | 'autoPin'>;
const layoutOf = ({ pins, columns, autoPin }: MonitorLayout): MonitorLayout => ({ pins, columns, autoPin });
const isSameLayout = (a: MonitorLayout, b: MonitorLayout): boolean => a.columns === b.columns && a.autoPin === b.autoPin && isSamePins(a.pins, b.pins);

// In memory while the mode is on, laid over the stored view here, where every writer passes: the picker, the sidebar's pin and the × cannot escape it
let draft: MonitorLayout | undefined;
// Kept by the pair it was made of, for the same reason as `parsed`
let laid: { stored: MonitorView; draft: MonitorLayout; view: MonitorView } | undefined;

export function readMonitorView(): MonitorView {
  const stored = readStoredMonitorView();
  if (draft === undefined) return stored;
  if (laid?.stored !== stored || laid.draft !== draft) laid = { stored, draft, view: { ...stored, ...draft } };
  return laid.view;
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const tell = (): void => { for (const listener of listeners) listener(); };

const isRestSame = (a: MonitorView, b: MonitorView): boolean =>
  a.filter === b.filter && a.shown === b.shown && a.sections === b.sections && a.collapsedWorkspaces === b.collapsedWorkspaces;

/** Writes what `change` answers and tells every reader; the same view back writes nothing. In organizar the layout goes to the draft and the rest
 * to the store (#967). */
export function updateMonitorView(change: (view: MonitorView) => MonitorView): void {
  const before = readMonitorView();
  const next = change(before);
  if (next === before) return;
  if (draft === undefined) writeView('monitor', next);
  else {
    if (!isRestSame(next, before)) writeView('monitor', { ...next, ...layoutOf(readStoredMonitorView()) });
    draft = layoutOf(next);
  }
  tell();
}

export const useMonitorView = (): MonitorView => useSyncExternalStore(subscribe, readMonitorView);

export const readIsOrganizing = (): boolean => draft !== undefined;
export const useIsOrganizing = (): boolean => useSyncExternalStore(subscribe, readIsOrganizing);

/** organizar (#967): from here the layout changes in a draft. Nothing while it is on. */
export function startOrganizing(): void {
  if (draft !== undefined) return;
  draft = layoutOf(readStoredMonitorView());
  tell();
}

/** concluir: the draft is kept, in one write. */
export function finishOrganizing(): void {
  if (draft === undefined) return;
  const kept = draft;
  const stored = readStoredMonitorView();
  draft = undefined;
  if (!isSameLayout(kept, stored)) writeView('monitor', { ...stored, ...kept });
  tell();
}

/** esc: the view is what was stored. */
export function cancelOrganizing(): void {
  if (draft === undefined) return;
  draft = undefined;
  tell();
}

/** The pins the Hive makes (#967), last. In organizar they go to the store and to the draft, so neither way out loses them. */
export function pinByItself(keys: readonly string[]): void {
  const pinned = (view: MonitorView): MonitorView => keys.reduce((next, key) => withPin(next, key), view);
  const [stored, shown] = [readStoredMonitorView(), readMonitorView()];
  const [nextStored, nextShown] = [pinned(stored), pinned(shown)];
  if (nextStored === stored && nextShown === shown) return;
  if (nextStored !== stored) writeView('monitor', nextStored);
  if (draft !== undefined) draft = layoutOf(nextShown);
  tell();
}
