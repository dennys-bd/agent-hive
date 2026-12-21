import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { t } from '@/i18n';
import { getJson } from '@/lib/api';
import { clickupSpacesUrl, clickupTreeUrl, treeKey } from '@/lib/settings-clickup';
import { type SourceReadError, sourceReadError } from '@/lib/source-read-error';
import { toast } from '@/lib/toast';
import type { ClickupColumn, ClickupScopeEntry, ClickupTeamStatus } from '../../types';

/** What Settings knows of ClickUp (#1249): the picker, the dialog, the detail and the sources card share it, so a tree is read once. */
export interface ClickupScopes {
  teams?: ClickupTeamStatus[]; // undefined until loadTeams answers
  spaces: Record<string, ClickupScopeEntry[]>; // by team
  trees: Record<string, ClickupScopeEntry[]>; // by treeKey(team, space)
  columns: Record<string, ClickupColumn[]>; // by source row id
  reading: Record<string, boolean>; // by team: a Spaces or tree read in flight
  teamErrors: Record<string, SourceReadError>; // by team: the last Spaces or tree read's failure, until another read starts
  rowErrors: Record<string, SourceReadError>; // by source row id: its columns or filter options read's failure
  loadTeams(fresh?: boolean): Promise<void>; // fresh: read again, as the Connections card on the same page may have connected or disconnected one
  loadSpaces(team: string): Promise<void>;
  loadTree(team: string, space: string): Promise<void>;
  loadAll(team: string, spaces: readonly string[]): Promise<void>; // the search's one read of every Space not yet read
  guard(rowId: string): () => boolean; // false once a newer scope read of the row started
  setColumns(rowId: string, columns: ClickupColumn[]): void; // clears the row's error
  failRow(rowId: string, err: unknown): void;
  clearRow(rowId: string): void; // a row left without a scope keeps no columns or failure of the old one
}

const TEAMS_URL = '/settings/clickup/teams';
const without = <T,>(record: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
// Once-per-key bookkeeping on an immutable set in a ref; module-level so a callback's deps stay honest
type Asked = { current: ReadonlySet<string> };
const ask = (asked: Asked, key: string): boolean => { const isNew = !asked.current.has(key); asked.current = new Set([...asked.current, key]); return isNew; };
const forget = (asked: Asked, key: string): void => { asked.current = new Set([...asked.current].filter((k) => k !== key)); };
const nothing = (): Promise<void> => Promise.resolve();

// No provider: an empty store that reads nothing, so a component renders on its own in a test
export const NO_CLICKUP_SCOPES: ClickupScopes = {
  spaces: {}, trees: {}, columns: {}, reading: {}, teamErrors: {}, rowErrors: {},
  loadTeams: nothing, loadSpaces: nothing, loadTree: nothing, loadAll: nothing, guard: () => () => true, setColumns: () => undefined, failRow: () => undefined, clearRow: () => undefined,
};
export const ClickupScopesContext = createContext<ClickupScopes>(NO_CLICKUP_SCOPES);
export const useClickupScopes = (): ClickupScopes => useContext(ClickupScopesContext);

// Each row's typed columns and read failure; the guard is Jira's project guard (use-jira-source-options), by row
function useRowState(): Pick<ClickupScopes, 'columns' | 'rowErrors' | 'guard' | 'setColumns' | 'failRow' | 'clearRow'> {
  const [columns, setColumnsOf] = useState<Record<string, ClickupColumn[]>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, SourceReadError>>({});
  const reads = useRef<Readonly<Record<string, number>>>({});
  const guard = useCallback((rowId: string) => {
    const n = (reads.current[rowId] ?? 0) + 1;
    reads.current = { ...reads.current, [rowId]: n };
    return () => reads.current[rowId] === n;
  }, []);
  const setColumns = useCallback((rowId: string, listed: ClickupColumn[]) => {
    setColumnsOf((c) => ({ ...c, [rowId]: listed }));
    setRowErrors((e) => without(e, rowId));
  }, []);
  const failRow = useCallback((rowId: string, err: unknown) => setRowErrors((e) => ({ ...e, [rowId]: sourceReadError(err) })), []);
  const clearRow = useCallback((rowId: string) => { setColumnsOf((c) => without(c, rowId)); setRowErrors((e) => without(e, rowId)); }, []);
  return { columns, rowErrors, guard, setColumns, failRow, clearRow };
}

/** The store Settings mounts. Each key (the teams, a team's Spaces, a Space's tree) is read once while Settings is open; a failure forgets its key,
 * so the next open or expand asks again. A failure shows by team until another read of that team starts, so a 429 midway stays shown. */
export function useClickupScopesStore(): ClickupScopes {
  const [teams, setTeams] = useState<ClickupTeamStatus[]>();
  const [spaces, setSpaces] = useState<Record<string, ClickupScopeEntry[]>>({});
  const [trees, setTrees] = useState<Record<string, ClickupScopeEntry[]>>({});
  const [inFlight, setInFlight] = useState<Record<string, number>>({});
  const [teamErrors, setTeamErrors] = useState<Record<string, SourceReadError>>({});
  const asked = useRef<ReadonlySet<string>>(new Set());
  const rows = useRowState();
  const once = useCallback(async (key: string, team: string, read: () => Promise<void>): Promise<void> => {
    if (!ask(asked, key)) return;
    setInFlight((r) => ({ ...r, [team]: (r[team] ?? 0) + 1 }));
    setTeamErrors((e) => without(e, team));
    try { await read(); }
    catch (err) { forget(asked, key); setTeamErrors((e) => ({ ...e, [team]: sourceReadError(err) })); }
    finally { setInFlight((r) => ({ ...r, [team]: (r[team] ?? 1) - 1 })); }
  }, []);
  const loadTeams = useCallback(async (fresh = false): Promise<void> => {
    if (fresh) forget(asked, TEAMS_URL);
    if (!ask(asked, TEAMS_URL)) return;
    try { const answer = await getJson<unknown>(TEAMS_URL); setTeams(Array.isArray(answer) ? (answer as ClickupTeamStatus[]) : []); }
    catch { forget(asked, TEAMS_URL); toast.error(t('settings.connections.clickup.failed')); } // as useClickupTeams: the listing has no control to sit by
  }, []);
  const loadSpaces = useCallback((team: string) => once(`spaces:${team}`, team, async () => {
    const listed = await getJson<ClickupScopeEntry[]>(clickupSpacesUrl(team));
    setSpaces((s) => ({ ...s, [team]: listed }));
  }), [once]);
  const loadTree = useCallback((team: string, space: string) => once(`tree:${treeKey(team, space)}`, team, async () => {
    const listed = await getJson<ClickupScopeEntry[]>(clickupTreeUrl(team, space));
    setTrees((tr) => ({ ...tr, [treeKey(team, space)]: listed }));
  }), [once]);
  const loadAll = useCallback(async (team: string, ids: readonly string[]) => { await Promise.all(ids.map((space) => loadTree(team, space))); }, [loadTree]);
  const reading = Object.fromEntries(Object.entries(inFlight).map(([team, n]) => [team, n > 0]));
  return { teams, spaces, trees, reading, teamErrors, loadTeams, loadSpaces, loadTree, loadAll, ...rows };
}
