// Settings › editor's languages as data (#780): which ones the list shows, what each row's summary and status say, the workspace chips'
// semantics and the formatters' detection. Pure, so node:test checks it; the components only render it.
import { formattersOf } from '../../formatters.js';
import { inScope, LANGUAGES, type LanguageDef } from '../../languages.js';
import {
  type EditorInstallEvent, type EditorInstalls, type FormatterId, type FormatterState, type InstallState, type LanguageId, LOCAL_MACHINE, type MachineId, type ServerId, type Workspace, type WorkspaceScope,
} from '../../types.js';

export type Servers = EditorInstalls['servers'];
/** One machine's servers as the page has them (#1350). was: the reason shown before it was asked again, so its banner stays meanwhile.
 *  reason: the refusal's own; 'distro_missing' for a distro WSL does not list; 'unknown' for any other failure. */
export type MachineRead =
  | { id: MachineId; read: 'reading'; was?: string }
  | { id: MachineId; read: 'refused'; reason: string }
  | { id: MachineId; read: 'read'; servers: Servers };
/** The installs the page holds: the host's syntax packages, and the servers of each machine in use. */
export interface PageInstalls { syntaxes?: EditorInstalls['syntaxes']; machines: readonly MachineRead[] }
/** Where a language's server is, over the machines that were read. */
export type ServerPlace = { kind: 'everywhere' } | { kind: 'only'; machine: MachineId } | { kind: 'some'; n: number; total: number };
export interface Summary { server?: { id: ServerId; place: ServerPlace }; formatters: FormatterId[] }

/** The machines the saved workspaces use (#1350), this computer first; with no workspace, this computer. */
export function machinesInUse(workspaces: readonly Pick<Workspace, 'machine'>[]): MachineId[] {
  const ids = [...new Set(workspaces.map((w) => w.machine))];
  if (ids.length === 0) return [LOCAL_MACHINE];
  return [...ids.filter((id) => id === LOCAL_MACHINE), ...ids.filter((id) => id !== LOCAL_MACHINE)];
}

/** In the order of the machines card (#1350); one its answer lacks goes last, and with no answer nothing moves. */
export function inMachinesOrder<T extends { id: MachineId }>(items: readonly T[], machines: readonly { id: MachineId }[] = []): T[] {
  const rank = ({ id }: T): number => {
    const at = machines.findIndex((m) => m.id === id);
    return at < 0 ? machines.length : at;
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

type Read = Extract<MachineRead, { read: 'read' }>;
const readOnes = ({ machines }: PageInstalls): Read[] => machines.filter((m): m is Read => m.read === 'read');

/** A server's state on one machine; undefined while that machine is not read. */
export const serverStateOn = (installs: PageInstalls, machine: MachineId, server: ServerId): InstallState | undefined =>
  readOnes(installs).find((m) => m.id === machine)?.servers[server];
/** Whether some read machine has the server. */
export const isServerInstalled = (installs: PageInstalls, server: ServerId): boolean => readOnes(installs).some((m) => m.servers[server]?.state === 'installed');
/** One server's line on one machine, as a key. */
export const lineKey = (machine: MachineId, server: string): string => `${machine} ${server}`;

/** A list row's status word (#780). */
export type LanguageStatus = { kind: 'installing' } | { kind: 'failed' } | { kind: 'requires'; tool: string } | { kind: 'update' };
export type LanguageShow = 'all' | 'installed' | 'attention';
const RANK: Record<LanguageStatus['kind'], number> = { installing: 0, failed: 1, requires: 2, update: 3 };

/** An installed item whose latest differs: atualização disponível (#780). */
export const isUpdate = (state: InstallState): state is { state: 'installed'; version: string; latest: string } =>
  state.state === 'installed' && state.latest !== undefined && state.latest !== state.version;

export function statusOfState(state: InstallState | undefined): LanguageStatus | undefined {
  if (state === undefined) return undefined;
  if (state.state === 'installing' || state.state === 'failed') return { kind: state.state };
  if (state.state === 'requires') return { kind: 'requires', tool: state.tool };
  return isUpdate(state) ? { kind: 'update' } : undefined;
}

// An unread machine gives nothing, so it counts in no status and no filter (#1350)
function itemsOf({ syntax, server }: LanguageDef, installs: PageInstalls): (InstallState | undefined)[] {
  return [
    syntax !== undefined && syntax !== 'builtin' ? installs.syntaxes?.[syntax] : undefined,
    ...(server === undefined ? [] : readOnes(installs).map((m) => m.servers[server])),
  ];
}

/** The language's most urgent status over its syntax and its server on every read machine (#780, #1350): installing › failed › requires › update. */
export const languageStatus = (def: LanguageDef, installs: PageInstalls): LanguageStatus | undefined =>
  itemsOf(def, installs).map(statusOfState).filter((s): s is LanguageStatus => s !== undefined).sort((a, b) => RANK[a.kind] - RANK[b.kind])[0];

/** instaladas (#780): a builtin syntax, or a syntax or server installed (an update included). */
export const isInstalledLanguage = (def: LanguageDef, installs: PageInstalls): boolean =>
  def.syntax === 'builtin' || itemsOf(def, installs).some((s) => s?.state === 'installed');

function placeOf(server: ServerId, installs: PageInstalls): ServerPlace | undefined {
  const read = readOnes(installs);
  const having = read.filter((m) => m.servers[server]?.state === 'installed');
  if (having.length === 0) return undefined;
  if (having.length === read.length) return { kind: 'everywhere' };
  return having.length === 1 ? { kind: 'only', machine: having[0].id } : { kind: 'some', n: having.length, total: read.length };
}

/** A row's summary (#780): the installed server and where it is (#1350), then the formatters found in some workspace. */
export function summaryOf(def: LanguageDef, installs: PageInstalls, states?: FormatterState[]): Summary {
  const place = def.server === undefined ? undefined : placeOf(def.server, installs);
  return {
    ...(def.server === undefined || place === undefined ? {} : { server: { id: def.server, place } }),
    formatters: formattersOf(def.id).filter((id) => (states?.find((s) => s.id === id)?.found.length ?? 0) > 0),
  };
}

/** The machines "nothing installed" may be said of (#1350): undefined when it needs no place. An unread distro is never claimed as empty, so
 *  the ones that were read are named; this computer alone reads as it always did, before its answer too. */
export function emptyOn(def: LanguageDef, installs: PageInstalls): readonly MachineId[] | undefined {
  const read = readOnes(installs);
  const isLocalAlone = installs.machines.every((m) => m.id === LOCAL_MACHINE);
  return def.server === undefined || isLocalAlone || read.length === installs.machines.length ? undefined : read.map((m) => m.id);
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Whether the filter matches a language (#780): its name, extensions, server, syntax package or formatters, accents and case aside. */
export function matchesLanguage(def: LanguageDef, name: string, query: string): boolean {
  const q = fold(query.trim());
  return q === '' || [name, ...def.extensions, def.server ?? '', def.syntax ?? '', ...formattersOf(def.id)].some((text) => fold(text).includes(q));
}

/** The languages the list shows (#780), in the catalog's order. */
export function shownLanguages(query: string, show: LanguageShow, installs: PageInstalls, nameOf: (id: LanguageId) => string): LanguageDef[] {
  return LANGUAGES.filter((def) => matchesLanguage(def, nameOf(def.id), query)).filter((def) => {
    if (show === 'installed') return isInstalledLanguage(def, installs);
    return show === 'all' || languageStatus(def, installs) !== undefined;
  });
}

/** atenção · {n} (#780). */
export const attentionCount = (installs: PageInstalls): number => LANGUAGES.filter((def) => languageStatus(def, installs) !== undefined).length;

/** A workspace ticked or unticked in the chips (#780): from all, the explicit list without it; a list keeps the workspaces' order. Ticking every
 * one is still a list: only all takes the workspaces added later. */
export function toggleScope(scope: WorkspaceScope, name: string, on: boolean, names: readonly string[]): WorkspaceScope {
  const current = scope === 'all' ? names : scope;
  const next = on ? [...current, name] : current.filter((n) => n !== name);
  return names.filter((n) => next.includes(n));
}

/** A supported formatter's detection in its scope (#780). */
export type Detection = { kind: 'found'; workspaces: string[] } | { kind: 'notFound' } | { kind: 'off' } | { kind: 'unknown' };
export function detectionOf(state: FormatterState | undefined, scope: WorkspaceScope): Detection {
  if (scope !== 'all' && scope.length === 0) return { kind: 'off' };
  if (state === undefined) return { kind: 'unknown' };
  const workspaces = state.found.filter((name) => inScope(scope, name));
  return workspaces.length > 0 ? { kind: 'found', workspaces } : { kind: 'notFound' };
}

/** Names as one phrase (#780): a, b and c. */
export const listOf = (names: readonly string[], and: string): string =>
  (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`);

/** The installs with one item's new state (#780), on the event's machine alone; one that is not read takes nothing (#1350). */
export function withInstallEvent(installs: PageInstalls, event: EditorInstallEvent): PageInstalls {
  if (event.kind === 'syntax') return installs.syntaxes === undefined ? installs : { ...installs, syntaxes: { ...installs.syntaxes, [event.id]: event.state } };
  return { ...installs, machines: installs.machines.map((m) => (m.id === event.machine && m.read === 'read' ? { ...m, servers: { ...m.servers, [event.id]: event.state } } : m)) };
}
