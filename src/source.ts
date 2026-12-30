import { isDeepStrictEqual } from 'node:util';
import type { GhToken } from './github-token.js';
import { gqlFor, loggedGql } from './sources/github-gql.js';
import { createGithubSource } from './sources/github.js';
import { RelationRereadError } from './blocker-errors.js';
import { REF_GRAMMARS, type RefGrammar } from './blocker-refs.js';
import { citedColumns, type Citation } from './tasks.js';
import { type ClickupCredential, clickupCredential, jiraCredential, renewClickupName, renewJiraName, type JiraCredential } from './credentials.js';
import { clickupFetch } from './sources/clickup-fetch.js';
import type { ClickupCall } from './sources/clickup-queries.js';
import { type ClickupSourceConfig, createClickupSource } from './sources/clickup.js';
import { isNotConnected } from './source-errors.js';
import { jiraFetch } from './sources/jira-fetch.js';
import { createJiraSource, type JiraSourceConfig } from './sources/jira.js';
import type { JiraCall } from './sources/jira-queries.js';
import { parseAuth } from './config.js';
import { isNetworkError } from './fork.js';
import type { Logger } from './log.js';
import type { ItemStore } from './read-model/items.js';
import type { Source, SourceConfig, SourceSpec, Config, FieldValue, FieldWrite, Gql, Item, ItemBlockers, BlockerRef, ProjectView, ReadOptions, RelationChange, SourceItem, SourceItemRead, SourceTree } from './types.js';
import { flatten } from './flows.js';

/** #820: what a test fakes of a jira source; each part defaults to the real one: jiraFetch, the stored login, the name rewrite. */
export interface JiraDeps {
  call?: JiraCall;
  agile?: JiraCall; // #826: the Agile API's transport; absent, jiraFetch with api agile
  credential?: (site: string) => Promise<JiraCredential | undefined>;
  renewName?: (site: string, name: string) => Promise<void>;
}

/** #1247: what a test fakes of a clickup source; each part defaults to the real one: clickupFetch, the stored login, the name rewrite. */
export interface ClickupDeps {
  call?: ClickupCall;
  credential?: (team: string) => Promise<ClickupCredential | undefined>;
  renewName?: (team: string, userId: string, name: string) => Promise<void>;
}

export interface SourceDeps {
  gql?: Gql; // GraphQL runner, injectable for tests; the default is the transport `auth.github` names
  log?: Logger; // every GraphQL call is logged at debug
  ghToken?: GhToken; // #503: cli's credential, held once per daemon; absent, cli GraphQL stays on gh
  jira?: JiraDeps; // #820: a jira source's transport, login and name rewrite; absent, the real ones
  clickup?: ClickupDeps; // #1247: a clickup source's transport, login and name rewrite; absent, the real ones
  items?: ItemStore; // #190: the read model a GitHub adapter stores its items in; absent (headless, setup mode, most tests): the wire as before
}

/** What the server hands createSource for one entry (#180): that source (its epics keys included, #30) next to the Comb's stages and the transport. */
export const sourceSpec = ({ auth, comb }: Config, source: SourceConfig): SourceSpec => ({ auth, source, ...flatten(comb.flows), end: comb.end });

/** One adapter for one source (#180): it reads only its own source's entries of the stages' and transitions' maps. */
export function createSource(spec: SourceSpec, deps: SourceDeps): Source {
  const { auth, source, stages, transitions, end } = spec;
  const cited = citedColumns(stages, transitions, source.name, end);
  switch (source.type) {
    case 'github': {
      // The log wraps whichever runner is in play, the configured transport or an injected one, so a test sees the same debug lines.
      // parseConfig requires auth next to a github source; a hand-built spec without it fails with that same message.
      const gql = deps.gql ?? gqlFor((auth ?? parseAuth(undefined)).github, { ghToken: deps.ghToken });
      return createGithubSource(source, cited, deps.log ? loggedGql(gql, deps.log) : gql, deps.log, deps.items);
    }
    case 'jira':
      return jiraAdapter(source, cited, deps);
    case 'clickup':
      return clickupAdapter(source, cited, deps);
  }
}

// One transport per site, the credential read on every call, so a reconnect is picked up with no new adapter
function jiraAdapter(source: JiraSourceConfig, cited: Citation[], deps: SourceDeps): Source {
  const credential = deps.jira?.credential ?? ((site: string) => jiraCredential(site));
  const call = deps.jira?.call ?? ((path: string, init?: RequestInit) => jiraFetch(source.site, path, init, { credential }));
  const agile = deps.jira?.agile ?? ((path: string, init?: RequestInit) => jiraFetch(source.site, path, init, { credential, api: 'agile' }));
  const renew = deps.jira?.renewName ?? ((site: string, name: string) => renewJiraName(site, name));
  return createJiraSource(source, cited, {
    call, agile, credential: () => credential(source.site), renewName: (name) => renew(source.site, name), ...(deps.items === undefined ? {} : { items: deps.items }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
}

// One transport per team, the credential read on every call, so a reconnect is picked up with no new adapter
function clickupAdapter(source: ClickupSourceConfig, cited: Citation[], deps: SourceDeps): Source {
  const { team } = source;
  const stored = deps.clickup?.credential ?? ((id: string) => clickupCredential(id));
  const credential = (): Promise<ClickupCredential | undefined> => stored(team);
  const call = deps.clickup?.call ?? ((path: string, init: RequestInit = {}) => clickupFetch(path, init, { team, credential }));
  const renew = deps.clickup?.renewName ?? ((id: string, userId: string, name: string) => renewClickupName(id, userId, name));
  return createClickupSource(source, cited, {
    call, credential, renewName: (userId, name) => renew(team, userId, name), ...(deps.items === undefined ? {} : { items: deps.items }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
}

/** #56, #810: a source's blocker ids as its tasks' own ids read. Under qualifyId an id the type's grammar calls short takes the shown prefix
 * on the way out (GitHub: `12` -> `foo-12`) and drops it on the way in; every other ref (`owner/repo#n`, a Jira `ABC-12`) passes both ways. */
interface BlockerIds { shownRef(r: BlockerRef): BlockerRef; shownBlockers(b: ItemBlockers): ItemBlockers; ownRef(ref: string): string }
function blockerIds(qualifyId: boolean, shown: string, grammar: RefGrammar): BlockerIds {
  const shownRef = (r: BlockerRef): BlockerRef => (qualifyId && grammar.isShort(r.id) ? { ...r, id: `${shown}-${r.id}` } : r);
  const ownRef = (ref: string): string => {
    const rest = ref.slice(shown.length + 1);
    return qualifyId && ref.startsWith(`${shown}-`) && grammar.isShort(rest) ? rest : ref;
  };
  return { shownRef, shownBlockers: (b) => ({ blockedBy: b.blockedBy.map(shownRef), blocking: b.blocking.map(shownRef) }), ownRef };
}

// #56: relate under the listed ids, in and out; a write whose re-read failed still carries its relations under them
function shownRelate(relate: NonNullable<Source['relate']>, own: (itemId: string) => string, ids: BlockerIds, item: (t: Item) => Item): NonNullable<Source['relate']> {
  return async (itemId, change) => {
    try {
      const written = await relate(own(itemId), { ...change, ref: ids.ownRef(change.ref) });
      return { blockers: ids.shownBlockers(written.blockers), ...(written.entry ? { entry: { ...written.entry, item: item(written.entry.item) } } : {}) };
    } catch (err) {
      throw err instanceof RelationRereadError ? new RelationRereadError(err.message, err.blockers && ids.shownBlockers(err.blockers)) : err;
    }
  };
}

/** One adapter behind its entry's name (#180): what it lists is namespaced (`<name>:<id>`, `source` set, the id qualified under qualifyId with
 * the prefix, else the name) and what it is handed is stripped back to its own id. The adapter never sees the prefix. The blocker ids go by
 * `grammar`, the entry type's unless a test hands another (#810). */
export function namespaced(entry: SourceConfig, adapter: Source, grammar: RefGrammar = REF_GRAMMARS[entry.type]): Source {
  const prefix = `${entry.name}:`;
  const own = (itemId: string): string => (itemId.startsWith(prefix) ? itemId.slice(prefix.length) : itemId);
  const shownPrefix = entry.prefix ?? entry.name;
  const named = (id: string): string => `${prefix}${id}`;
  // #28: the tree links name items too, so they carry the same prefix as itemId; an absent key stays absent
  const linked = ({ parent, children, closedChildren }: Item): Partial<Item> => ({
    ...(parent === undefined ? {} : { parent: named(parent) }),
    ...(children === undefined ? {} : { children: children.map(named) }),
    ...(closedChildren === undefined ? {} : { closedChildren: closedChildren.map(named) }),
  });
  const ids = blockerIds(entry.qualifyId, shownPrefix, grammar);
  const shownId = (id: string): string => (entry.qualifyId ? `${shownPrefix}-${id}` : id);
  // #1213: the tree members under the ids the listed tasks carry
  const shownTree = ({ members, children }: SourceTree): SourceTree => ({
    members: members.map((m) => ({ ...m, itemId: named(m.itemId), id: shownId(m.id) })),
    children: Object.fromEntries(Object.entries(children).map(([id, under]) => [named(id), under.map(named)])),
  });
  const item = (t: Item): Item => ({
    ...t, ...linked(t), ...(t.blockers ? { blockers: ids.shownBlockers(t.blockers) } : {}),
    itemId: named(t.itemId), source: entry.name, id: shownId(t.id),
  });
  const { comments, comment, documents, createDepth, project, fieldsOf, setField, create, relate, findBlockers, setRelation, stored, tree } = adapter;
  const shown = (list: SourceItem[]): SourceItem[] => list.map((c) => ({ ...c, item: item(c.item) })); // #191: listItems' and stored's one mapping
  // #756: the native view's rows under the same namespaced ids the listed tasks carry, so a row finds its task; the id stays the issue number
  const rows = (view: ProjectView): ProjectView => ({ ...view, items: view.items.map((i) => ({ ...i, itemId: `${prefix}${i.itemId}` })) });
  // #686: a write's answer under the ids the listed tasks carry: the row as the native view's, the entry as listItems' own
  const written = (w: FieldWrite): FieldWrite => ({
    ...w, row: { ...w.row, itemId: `${prefix}${w.row.itemId}` }, ...(w.entry ? { entry: { ...w.entry, item: item(w.entry.item) } } : {}),
  });
  // #567: one item's read under the listed ids, through listItems' own item mapping; the url passes untouched
  const read = (r: SourceItemRead): SourceItemRead => ('entry' in r ? { ...r, entry: { ...r.entry, item: item(r.entry.item) } } : 'item' in r ? { ...r, item: item(r.item) } : r);
  // #767: an issue off the Project has no item to name; #831: the parent reaches the adapter as its own id, as every id it is handed
  const created = create && (async (fields: Parameters<NonNullable<Source['create']>>[0]) => {
    const made = await create(fields.parent === undefined ? fields : { ...fields, parent: own(fields.parent) });
    return made.itemId === undefined ? made : { ...made, itemId: `${prefix}${made.itemId}` };
  });
  return {
    ...adapter,
    listItems: async () => shown(await adapter.listItems()),
    // #1213: absent stays absent, and so does an answer not read yet
    ...(tree ? { tree: () => {
      const found = tree();
      return found && shownTree(found);
    } } : {}),
    item: async (itemId, url) => read(await adapter.item(own(itemId), url)),
    ...(stored ? { stored: async () => shown(await stored()) } : {}),
    setColumn: (itemId, column) => adapter.setColumn(own(itemId), column),
    apply: (itemId, action, url) => adapter.apply(own(itemId), action, url),
    ...(created ? { create: created } : {}),
    ...(comments ? { comments: (itemId: string) => comments(own(itemId)) } : {}),
    // #832: the decomposition write hands the namespaced itemId; the adapter's own id goes to issuePath
    ...(comment ? { comment: (itemId: string, body: string) => comment(own(itemId), body) } : {}),
    ...(documents ? { documents: { create: (itemId: string, body: string) => documents.create(own(itemId), body), edit: (itemId: string, id: string, body: string) => documents.edit(own(itemId), id, body) } } : {}), // #1262
    ...(createDepth ? { createDepth: (itemId: string) => createDepth(own(itemId)) } : {}),
    ...(project ? { project: async (options?: ReadOptions) => rows(await project(options)) } : {}),
    ...(fieldsOf ? { fieldsOf: (itemId: string, options?: ReadOptions) => fieldsOf(own(itemId), options) } : {}),
    ...(setField ? { setField: async (itemId: string, field: string, value: FieldValue) => written(await setField(own(itemId), field, value)) } : {}),
    ...(relate ? { relate: shownRelate(relate, own, ids, item) } : {}),
    // #829: the write under the listed ids. A relation's ref is a Jira key, which no grammar calls short, so refs pass both ways untouched
    ...(setRelation ? {
      setRelation: async (itemId: string, change: RelationChange) => {
        const w = await setRelation(own(itemId), change);
        return w.entry ? { ...w, entry: { ...w.entry, item: item(w.entry.item) } } : w;
      },
    } : {}),
    // #57: the search under the listed ids, so a found issue reads as the section's rows and tasks do
    ...(findBlockers ? { findBlockers: async (itemId: string, text: string) => (await findBlockers(own(itemId), text)).map(ids.shownRef) } : {}),
  };
}

// What an adapter bakes in at creation, per entry: the entry (its epics keys included, #30), its cited columns and the transport. A change of
// any needs a new instance.
const bakedIn = (config: Config, name: string): unknown[] => [
  config.comb.sources.find((b) => b.name === name), citedColumns(flatten(config.comb.flows).stages, flatten(config.comb.flows).transitions, name, config.comb.end), config.auth,
];

/** One namespaced source per comb.sources entry, in order, keyed by name (#180). With `reuse` (the live config and sources) an entry whose
 * baked-in parts did not change keeps its live instance, so a write already in flight keeps its chain. */
export function createSources(config: Config, build: (spec: SourceSpec) => Source, reuse?: { config: Config; sources: ReadonlyMap<string, Source> }): Map<string, Source> {
  return new Map(config.comb.sources.map((entry): [string, Source] => {
    const kept = reuse?.sources.get(entry.name);
    const same = reuse !== undefined && kept !== undefined && isDeepStrictEqual(bakedIn(reuse.config, entry.name), bakedIn(config, entry.name));
    return [entry.name, same && kept ? kept : namespaced(entry, build(sourceSpec(config, entry)))];
  }));
}

/** #291: deferOffline (the boot only) keeps a source whose resolve failed on the network; log: its warn and its late info. */
export interface ResolveOptions { deferOffline?: boolean; log?: Pick<Logger, 'warn' | 'info'> }

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// #291: a source the network kept out at boot. The poll already goes through listItems, so the retry rides it: no state in the server, no
// reducer rule. A failed resolve rejects the poll, which pollFailed shows on the source's status; the writes keep the adapter's own refusal
function resolvedOnPoll(name: string, source: Source, log?: Pick<Logger, 'info'>): Source {
  let isResolved = false;
  // A Settings save reuses this wrapper (createSources) and resolves it through here: the next poll must not resolve it again
  const resolveFields = async (): Promise<void> => {
    await source.resolveFields();
    isResolved = true;
  };
  return {
    ...source,
    resolveFields,
    listItems: async () => {
      if (!isResolved) {
        await resolveFields();
        log?.info(`source ${name}: resolved on a later poll`);
      }
      return source.listItems();
    },
  };
}

/** resolveFields on every source, in order; a failure rejects naming its source (#180): what boot and a save refuse with. With deferOffline
 * (#291) a network failure is no broken config: that source comes back resolved on its next poll, and the others as they are. */
export async function resolveSources(sources: ReadonlyMap<string, Source>, opts: ResolveOptions = {}): Promise<Map<string, Source>> {
  const resolved = new Map<string, Source>();
  for (const [name, source] of sources) {
    try {
      await source.resolveFields();
      resolved.set(name, source);
    } catch (err) {
      // #291, #820: neither an offline source nor one whose login is missing is a broken config at boot; its next poll shows why
      const deferred = isNetworkError(err) || isNotConnected(err);
      if (opts.deferOffline !== true || !deferred) throw new Error(`source ${name}: ${reasonOf(err)}`);
      opts.log?.warn(`source ${name}: ${isNotConnected(err) ? 'not connected' : 'offline'} at boot, resolved on a later poll (${reasonOf(err).split('\n')[0]})`);
      resolved.set(name, resolvedOnPoll(name, source, opts.log));
    }
  }
  return resolved;
}
