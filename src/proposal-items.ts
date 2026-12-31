// The items of a proposal (#1405): per kind, one schema and three pure functions over a Config. The tool's input, the stored file and the read
// view are written over this registry: a new kind is one entry in SCHEMAS, in both unions and in REGISTRY. The Hive-wide kinds come with
// #1406 and are refused by name until then.
import { z } from 'zod';
import { zodIssues } from './benchmark/draft-schema.js';
import { workspaceByName } from './config.js';
import { isRecord } from './rate-limits.js';
import type { AffectedWorkspace, Config, ProposalItem, ProposalItems, ProposalKind, ProposedItem, ProposedItemOf, VariableValue, Workspace } from './types.js';
import { savedValues, withVariable } from './variable-save.js';

const ITEMS_MAX = 50;
const REASON_MAX = 500;
const KIND_SHOWN = 40; // of an unknown kind, in its refusal
const LIST_MESSAGE = `items must be a list of 1 to ${ITEMS_MAX} items`;
const TWICE_MESSAGE = 'another item of the list has the same target';

const SHARED_KINDS = ['command', 'semaphore', 'formatter', 'checker', 'languageServer'] as const satisfies readonly ProposalKind[]; // #1406 empties it
type OwnKind = Exclude<ProposalKind, (typeof SHARED_KINDS)[number]>;

// Shape only: a timeout's grammar, a branch's name and a path's rules are the save's checks, whose words the page shows. Trimmed as the form
// trims (workspaceFrom, src/ui/lib/settings-form.ts); a script stays as sent, so the line numbers of a refusal are its own
const NOT_BLANK = 'must not be blank';
const script = z.string().refine((text) => text.trim() !== '', NOT_BLANK);
const word = z.string().trim().min(1, NOT_BLANK);
const VALUE = z.union([z.string(), z.number().int(), z.boolean(), z.null()]) satisfies z.ZodType<VariableValue>;
const line = word.max(REASON_MAX);
const reason = z.strictObject({ text: line, source: z.union([z.literal('session'), z.strictObject({ file: line })]) });

// strictObject: a plain object would drop an `env` in silence, and no item may carry one
const SCHEMAS = {
  setup: z.strictObject({ kind: z.literal('setup'), value: script, reason }),
  teardown: z.strictObject({ kind: z.literal('teardown'), value: script, reason }),
  setupTimeout: z.strictObject({ kind: z.literal('setupTimeout'), value: word, reason }),
  teardownTimeout: z.strictObject({ kind: z.literal('teardownTimeout'), value: word, reason }),
  baseBranch: z.strictObject({ kind: z.literal('baseBranch'), value: word, reason }),
  nestedRepo: z.strictObject({ kind: z.literal('nestedRepo'), value: word, reason }),
  variable: z.strictObject({ kind: z.literal('variable'), name: word, value: VALUE, reason }),
} satisfies { [K in OwnKind]: z.ZodType<ProposedItemOf<K>> };

/** An item as a session sends it. */
export const PROPOSED_ITEM = z.discriminatedUnion('kind', [
  SCHEMAS.setup, SCHEMAS.teardown, SCHEMAS.setupTimeout, SCHEMAS.teardownTimeout, SCHEMAS.baseBranch, SCHEMAS.nestedRepo, SCHEMAS.variable,
]);

const { $schema: _dialect, ...itemsSchema } = z.toJSONSchema(z.array(PROPOSED_ITEM).min(1).max(ITEMS_MAX), { io: 'input' });
/** What hive_propose publishes as its list's shape (#1407). It checks nothing: parseItems does, with the item's index in its words. */
export const ITEMS_SCHEMA = itemsSchema;

const KEPT = { id: z.string().min(1), applied: z.boolean() };
const KEPT_TEXT = { ...KEPT, was: z.string().optional() }; // the plain type: a config may hold a text the item's schema refuses (`setup: ""`)
/** An item as the store keeps it. */
export const STORED_ITEM = z.discriminatedUnion('kind', [
  SCHEMAS.setup.extend(KEPT_TEXT), SCHEMAS.teardown.extend(KEPT_TEXT), SCHEMAS.setupTimeout.extend(KEPT_TEXT), SCHEMAS.teardownTimeout.extend(KEPT_TEXT),
  SCHEMAS.baseBranch.extend(KEPT_TEXT), SCHEMAS.nestedRepo.extend(KEPT_TEXT), SCHEMAS.variable.extend({ ...KEPT, was: VALUE.optional() }),
]) satisfies z.ZodType<ProposalItem>;

/** Why a sent list is refused; index: the item at fault, absent when it is the list itself. */
export interface ItemsProblem { index?: number; message: string }

const KNOWN: readonly string[] = [...Object.keys(SCHEMAS), ...SHARED_KINDS];

function parseItem(raw: unknown): ProposedItem | string {
  if (!isRecord(raw)) return 'an item must be an object';
  const { kind } = raw;
  if (typeof kind !== 'string') return `kind must be one of ${KNOWN.join(', ')}`;
  if (!KNOWN.includes(kind)) return `unknown kind ${JSON.stringify(kind.slice(0, KIND_SHOWN))}: one of ${KNOWN.join(', ')}`;
  if ((SHARED_KINDS as readonly string[]).includes(kind)) return `kind "${kind}" is not supported yet`;
  const parsed = PROPOSED_ITEM.safeParse(raw);
  return parsed.success ? parsed.data : zodIssues(parsed.error).join('; ');
}

// What an item changes: two on one target could not both stand, and items never depend on each other
function targetOf(item: ProposedItem): string {
  if (item.kind === 'variable') return `${item.kind} ${item.name}`;
  return item.kind === 'nestedRepo' ? `${item.kind} ${item.value}` : item.kind;
}

/** The items of a sent list, or the first problem. */
export function parseItems(raw: unknown): ProposedItem[] | ItemsProblem {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ITEMS_MAX) return { message: LIST_MESSAGE };
  const items: ProposedItem[] = [];
  const targets = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const item = parseItem(entry);
    if (typeof item === 'string') return { index, message: item };
    if (targets.has(targetOf(item))) return { index, message: TWICE_MESSAGE };
    targets.add(targetOf(item));
    items.push(item);
  }
  return items;
}

interface ItemFunctions<K extends ProposalKind> {
  /** The workspace's own value; undefined when it has none. */
  today(config: Config, workspace: string, item: ProposedItemOf<K>): ProposalItems[K]['value'] | undefined;
  apply(config: Config, workspace: string, item: ProposedItemOf<K>): Config;
  /** The other workspaces the item changes. */
  affects(config: Config, workspace: string, item: ProposedItemOf<K>): AffectedWorkspace[];
}

const onlyHere = (): AffectedWorkspace[] => [];

function withWorkspace(config: Config, name: string, change: (workspace: Workspace) => Workspace): Config {
  if (workspaceByName(config, name) === undefined) return config;
  return { ...config, comb: { ...config.comb, workspaces: config.comb.workspaces.map((w) => (w.name === name ? change(w) : w)) } };
}

// The five kinds that are one text key of the workspace
const textKey = (key: 'setup' | 'teardown' | 'setupTimeout' | 'teardownTimeout' | 'baseBranch') => ({
  today: (config: Config, workspace: string): string | undefined => workspaceByName(config, workspace)?.[key],
  apply: (config: Config, workspace: string, { value }: { value: string }): Config => withWorkspace(config, workspace, (w) => ({ ...w, [key]: value })),
  affects: onlyHere,
});

const nestedRepo: ItemFunctions<'nestedRepo'> = {
  today: (config, workspace, { value }) => workspaceByName(config, workspace)?.nestedRepos.find((path) => path === value),
  // notNestedRepos stays: a path the user dismissed is refused by the parser, as the form's save is
  apply: (config, workspace, { value }) => withWorkspace(config, workspace, (w) => (w.nestedRepos.includes(value) ? w : { ...w, nestedRepos: [...w.nestedRepos, value] })),
  affects: onlyHere,
};

const variable: ItemFunctions<'variable'> = {
  today: (config, workspace, { name }) => {
    const own = workspaceByName(config, workspace)?.variables ?? {};
    return Object.hasOwn(own, name) ? own[name] : undefined;
  },
  apply: (config, workspace, { name, value }) => {
    if (workspaceByName(config, workspace) === undefined) return config;
    const saved = savedValues(config, name); // withVariable writes the variable whole: a value left out would be erased
    return withVariable(config, name, { ...saved, workspaces: { ...saved.workspaces, [workspace]: value } });
  },
  affects: onlyHere,
};

const REGISTRY: { [K in OwnKind]: ItemFunctions<K> } = {
  setup: textKey('setup'), teardown: textKey('teardown'), setupTimeout: textKey('setupTimeout'), teardownTimeout: textKey('teardownTimeout'),
  baseBranch: textKey('baseBranch'), nestedRepo, variable,
};

type OwnItem = Extract<ProposedItem, { kind: OwnKind }>;
const isOwn = (item: ProposedItem): item is OwnItem => Object.hasOwn(REGISTRY, item.kind);
// parseItems lets no Hive-wide kind through, so one here is a bug of the caller
function ownItem(item: ProposedItem): OwnItem {
  if (!isOwn(item)) throw new Error(`no item functions for kind ${item.kind}`);
  return item;
}
const functionsOf = <K extends OwnKind>(kind: K): ItemFunctions<K> => REGISTRY[kind];

/** The workspace's own value of what the item sets, undefined when it has none. */
export function todayOf(config: Config, workspace: string, item: ProposedItem): ProposedItem['value'] | undefined {
  const own = ownItem(item);
  return functionsOf<OwnKind>(own.kind).today(config, workspace, own);
}

/** The config with the item applied; the same config when it has no such workspace. */
export function applyItem(config: Config, workspace: string, item: ProposedItem): Config {
  const own = ownItem(item);
  return functionsOf<OwnKind>(own.kind).apply(config, workspace, own);
}

export function affectsOf(config: Config, workspace: string, item: ProposedItem): AffectedWorkspace[] {
  const own = ownItem(item);
  return functionsOf<OwnKind>(own.kind).affects(config, workspace, own);
}

/** A sent item as the Hive keeps it. The cast: `was` is the item's own kind's value, a link the union loses. */
export const stampItem = (item: ProposedItem, id: string, was: ProposedItem['value'] | undefined): ProposalItem =>
  ({ ...item, id, ...(was === undefined ? {} : { was }), applied: false }) as ProposalItem;

/** A kept item back in the shape a session sends (#1407), whose schema refuses what the Hive stamped. */
export const sentItem = ({ id: _id, was: _was, applied: _applied, ...item }: ProposalItem): ProposedItem => item;
