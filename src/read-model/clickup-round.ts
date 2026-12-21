import { type ClickupCredential, clickupCredential } from '../credentials.js';
import type { Logger } from '../log.js';
import { inRetryWait } from '../polling.js';
import { isNotConnected, isRateLimited, type ReportRetry } from '../source-errors.js';
import { clickupFetch } from '../sources/clickup-fetch.js';
import { type ClickupCall, scopeKey } from '../sources/clickup-queries.js';
import { scopeOf } from '../sources/clickup-scope.js';
import { type ClickupSyncDeps, passScope, syncScope } from '../sources/clickup-sync.js';
import type { ClickupScopePath, SourceConfig, SourceSync } from '../types.js';
import type { ReadModel, SyncKind } from './db.js';

/** The full pass's spacing (#1251): it reads whole rows, the only way a dependency, a deletion or a lost List reaches the model. */
export const CLICKUP_PASS_EVERY_MS = 15 * 60_000;

/** A clickup source as the round reads it: its name, where it reads, and the retry wait its sync line holds (#812). */
export interface ClickupRoundSource { name: string; team: string; scope: ClickupScopePath; backoffUntil?: string }

/** What the ClickUp round needs: the loop's model, event, log, clock and stop, and each team's stored login and transport. */
export interface ClickupRoundDeps {
  db: ReadModel;
  credential(team: string): Promise<ClickupCredential | undefined>;
  call(team: string): ClickupCall;
  reportRetry: ReportRetry;
  notify(repository: string, kinds: SyncKind[]): void;
  log: Pick<Logger, 'debug' | 'error'>;
  now(): Date;
  isStopped(): boolean;
}

/** The round's deps from the loop's own: a test's fakes, or the stored login and clickupFetch reading it on every call (a reconnect is picked up). */
export function clickupRoundDepsOf(
  base: Omit<ClickupRoundDeps, 'credential' | 'call'>, fakes: Partial<Pick<ClickupRoundDeps, 'credential' | 'call'>> = {},
): ClickupRoundDeps {
  const credential = fakes.credential ?? ((team: string) => clickupCredential(team));
  return { ...base, credential, call: fakes.call ?? ((team) => (path, init = {}) => clickupFetch(path, init, { team, credential: () => credential(team) })) };
}

/** Each clickup member of the config as the round reads it, its wait taken from its sync line. */
export function clickupRoundSources(sources: readonly SourceConfig[], syncs: Readonly<Record<string, SourceSync>>): ClickupRoundSource[] {
  return sources.flatMap((source) => {
    if (source.type !== 'clickup') return [];
    const until = Object.hasOwn(syncs, source.name) ? syncs[source.name].backoffUntil : undefined;
    return [{ name: source.name, team: source.team, scope: source.scope, ...(until === undefined ? {} : { backoffUntil: until }) }];
  });
}

interface Group { team: string; scope: ClickupScopePath; key: string; sources: ClickupRoundSource[] }

// By team, then scope, in first-seen order: two sources over one scope share a sync
function groupsOf(sources: readonly ClickupRoundSource[]): Group[] {
  const groups = new Map<string, Group>();
  for (const source of sources) {
    const key = scopeKey(scopeOf(source.scope));
    const id = JSON.stringify([source.team, key]);
    const group = groups.get(id);
    groups.set(id, group === undefined ? { team: source.team, scope: source.scope, key, sources: [source] } : { ...group, sources: [...group.sources, source] });
  }
  return [...groups.values()];
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const whereOf = (group: Group): string => `clickup:${group.team}/${group.key}`;

// The stamp sits beside the cursor in sync_scopes: persisted, so a restart does not pass early
function stamp(deps: ClickupRoundDeps, sync: ClickupSyncDeps, key: string): void {
  deps.db.setScope(sync.source, key, 'pass', { cursor: null, etag: null, syncedAt: deps.now().toISOString() });
}

const isPassDue = (at: string | null | undefined, now: Date): boolean => !(now.getTime() - Date.parse(at ?? '') < CLICKUP_PASS_EVERY_MS);

// A sync with no cursor before it is a pass already, since syncScope falls to passScope. An empty or lost scope never gets a cursor, so the
// stamp alone spaces its passes: without it every round would pass it. A pass that fails after the sync stored rows still names them, and the
// unwritten stamp keeps it due
async function syncGroup(deps: ClickupRoundDeps, group: Group, sync: ClickupSyncDeps): Promise<void> {
  const first = deps.db.items.cursor(sync.source, group.key) === null;
  const passDue = isPassDue(deps.db.scope(sync.source, group.key, 'pass')?.syncedAt, deps.now());
  if (first && !passDue) return;
  let changed = (await syncScope(sync)).changed;
  try {
    if (first) stamp(deps, sync, group.key);
    else if (passDue) {
      changed = (await passScope(sync)).changed || changed;
      stamp(deps, sync, group.key);
    }
  } finally {
    if (changed) deps.notify(whereOf(group), ['items']);
  }
}

// A failed report is logged, never thrown
async function reportAll(deps: ClickupRoundDeps, sources: readonly ClickupRoundSource[], until: string): Promise<void> {
  await Promise.all(sources.map((source) => deps.reportRetry(source.name, until).catch((err: unknown) => {
    deps.log.error(`read model: the retry of ${source.name} was not reported: ${reasonOf(err)}`);
  })));
}

// A missing login or a 401: one debug line. A 429: the retry for every source of the team, since the limit is the token's. Else one error line
async function runGroup(deps: ClickupRoundDeps, group: Group, teamSources: readonly ClickupRoundSource[]): Promise<boolean> {
  const where = whereOf(group);
  try {
    const cred = await deps.credential(group.team);
    if (cred === undefined) {
      deps.log.debug(`read model: ${where} is not synced: clickup:${group.team} is not connected`);
      return false;
    }
    const sync: ClickupSyncDeps = {
      call: deps.call(group.team), db: deps.db, source: `clickup:${group.team}:${cred.userId}`, team: group.team, scope: scopeOf(group.scope), now: () => deps.now().getTime(),
    };
    await syncGroup(deps, group, sync);
    return false;
  } catch (err) {
    if (isRateLimited(err)) {
      await reportAll(deps, teamSources, err.retryAt);
      return true;
    }
    if (isNotConnected(err)) deps.log.debug(`read model: ${where} is not synced: ${err.message}`);
    else deps.log.error(`read model: the sync of ${where} failed: ${reasonOf(err)}`);
    return false;
  }
}

/** The ClickUp part of a round (#1251): one sync per team and scope, in config order, and a full pass every CLICKUP_PASS_EVERY_MS. A team waits
 * while any of its sources waits out a rate limit. A stop is checked before each group. Never rejects. */
export async function syncClickup(deps: ClickupRoundDeps, sources: readonly ClickupRoundSource[]): Promise<void> {
  const limited = new Set<string>(); // a team that was limited this round: its other scopes would only be refused too
  for (const group of groupsOf(sources)) {
    if (deps.isStopped()) return; // the database must never close under a transaction
    const now = deps.now().getTime();
    const teamSources = sources.filter((source) => source.team === group.team);
    if (limited.has(group.team) || teamSources.some((source) => inRetryWait(source, now))) continue;
    if (await runGroup(deps, group, teamSources)) limited.add(group.team);
  }
}
