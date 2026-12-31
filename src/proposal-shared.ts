// The kinds of a proposal's item that write a Hive-wide setting (#1406): per kind, its schema, the plain shape of its `was`, and its three
// functions. An item says what it writes and nothing is repaired on the way: what the parser refuses in a Settings save, it refuses here.
import { z } from 'zod';
import { checkersOf } from './checkers.js';
import { workspaceByName } from './config.js';
import { formattersOf } from './formatters.js';
import { inScope, isLanguageId, languageDef, toggleScope } from './languages.js';
import { type ItemFunctions, KEPT, onlyHere, reason, word } from './proposal-parts.js';
import { type ConfigProblem, isProblem, problem } from './reason.js';
import { resolveImpl } from './run-commands.js';
import type {
  AffectedWorkspace, Command, CommandImpl, CommandSemaphore, Config, LanguageConfig, LanguageFormatter, LanguageId, ProposedCommand, ProposedItemOf, ProposedSemaphore, ProposedTool, WorkspaceScope,
} from './types.js';

type SharedKind = 'command' | 'semaphore' | 'formatter' | 'checker' | 'languageServer';

const NAMES_NOTHING = 'must name at least one setting';
const namesSomething = (value: object): boolean => Object.keys(value).length > 0;

const newSemaphore = z.strictObject({ name: word, limit: z.number(), reservation: word });
const lineSemaphore = z.union([word, newSemaphore], { error: 'must be a semaphore\'s name, or its name, limit and reservation alone' });

// The form keeps the arguments as one text split on whitespace: one with a space inside would change on its next save
const argument = z.string().regex(/^\S+$/, 'must be one word, with no space');
const toolValue = z.strictObject({ enabled: z.boolean().optional(), args: z.array(argument).min(1).optional(), here: z.boolean().optional() }).refine(namesSomething, NAMES_NOTHING);
const toolWas = z.strictObject({ enabled: z.boolean().optional(), args: z.array(z.string()).optional(), here: z.boolean().optional() });
const hereValue = z.strictObject({ here: z.boolean() });

// strictObject at every level: a plain object would drop an `env` in silence. Refinements sit on `value`, so the store can still extend the item
export const SHARED_SCHEMAS = {
  command: z.strictObject({
    kind: z.literal('command'), name: word, create: z.strictObject({ menu: z.boolean().optional(), timeout: word.optional() }).optional(),
    value: z.strictObject({ command: word, semaphore: lineSemaphore.optional() }), reason,
  }),
  semaphore: z.strictObject({
    kind: z.literal('semaphore'), name: word,
    value: z.strictObject({ limit: z.number().optional(), reservation: word.optional() }).refine(namesSomething, NAMES_NOTHING), reason,
  }),
  formatter: z.strictObject({ kind: z.literal('formatter'), language: word, tool: word, value: toolValue, reason }),
  checker: z.strictObject({ kind: z.literal('checker'), language: word, tool: word, value: toolValue, reason }),
  languageServer: z.strictObject({ kind: z.literal('languageServer'), language: word, value: hereValue, reason }),
} satisfies { [K in SharedKind]: z.ZodType<ProposedItemOf<K>> };

/** What the store adds to each kind. `was` in its plain shape: a config may hold what an item's schema refuses (no arguments, say). */
export const SHARED_KEPT = {
  command: {
    ...KEPT, was: z.strictObject({
      command: z.string(), semaphore: z.union([z.string(), z.strictObject({ name: z.string(), limit: z.number(), reservation: z.string() })]).optional(),
    }).optional(),
  },
  semaphore: { ...KEPT, was: z.strictObject({ limit: z.number().optional(), reservation: z.string().optional() }).optional() },
  formatter: { ...KEPT, was: toolWas.optional() },
  checker: { ...KEPT, was: toolWas.optional() },
  languageServer: { ...KEPT, was: hereValue.optional() },
};

// Of a value whose keys are optional, the ones the item names: one deep comparison then tells both "already set" and "changed since"
const onlyNamed = <T extends object>(now: T, sent: T): T => Object.fromEntries(Object.entries(now).filter(([key]) => Object.hasOwn(sent, key))) as T;
const othersOf = (config: Config, workspace: string): string[] => config.comb.workspaces.map((w) => w.name).filter((name) => name !== workspace);

const commandOf = (config: Config, name: string): Command | undefined => config.comb.commands.find((c) => c.name === name);
const semaphoreOf = (config: Config, name: string): CommandSemaphore | undefined => config.commandSemaphores.find((s) => s.name === name);

// The line's semaphore as the item states its own: by name, or whole when the item brings that same one
function semaphoreToday(config: Config, sent: ProposedCommand['semaphore'], own: string | undefined): ProposedCommand['semaphore'] {
  if (sent === undefined || own === undefined) return undefined;
  return typeof sent === 'string' || sent.name !== own ? own : semaphoreOf(config, own);
}

// Two commands of one proposal may bring the same semaphore; neither may change one that is there
function withSemaphore(config: Config, sent: ProposedCommand['semaphore']): Config | ConfigProblem {
  if (sent === undefined || typeof sent === 'string') return config;
  const held = semaphoreOf(config, sent.name);
  if (held === undefined) return { ...config, commandSemaphores: [...config.commandSemaphores, sent] };
  return held.limit === sent.limit && held.reservation === sent.reservation ? config : problem('semaphoreTaken', { name: sent.name });
}

// The line in its place, or last; a line sent with no semaphore keeps the one it had, since no item clears a setting
function withLine(command: Command, line: CommandImpl): Command {
  const isThere = command.impls.some((impl) => impl.workspace === line.workspace);
  return { ...command, impls: isThere ? command.impls.map((impl) => (impl.workspace === line.workspace ? { ...impl, ...line } : impl)) : [...command.impls, line] };
}

// As the form starts one: in the menu, no env
const newCommand = (name: string, line: CommandImpl, { menu = true, timeout }: { menu?: boolean; timeout?: string } = {}): Command =>
  ({ name, impls: [line], menu, env: {}, ...(timeout === undefined ? {} : { timeout }) });

function applyCommand(config: Config, workspace: string, { name, create, value }: ProposedItemOf<'command'>): Config | ConfigProblem {
  if (workspaceByName(config, workspace) === undefined) return config;
  const isThere = commandOf(config, name) !== undefined;
  if (isThere && create !== undefined) return problem('commandTaken', { name });
  if (!isThere && create === undefined) return problem('commandUnknown', { name });
  const next = withSemaphore(config, value.semaphore);
  if (isProblem(next)) return next;
  const semaphore = typeof value.semaphore === 'object' ? value.semaphore.name : value.semaphore;
  const line: CommandImpl = { workspace, command: value.command, ...(semaphore === undefined ? {} : { semaphore }) };
  const { commands } = next.comb;
  return { ...next, comb: { ...next.comb, commands: isThere ? commands.map((c) => (c.name === name ? withLine(c, line) : c)) : [...commands, newCommand(name, line, create)] } };
}

const command: ItemFunctions<'command'> = {
  // The own line alone, as a variable's own value: the other workspaces' line is not this workspace's to compare with
  today: (config, workspace, { name, value }) => {
    const own = commandOf(config, name)?.impls.find((impl) => impl.workspace === workspace);
    if (own === undefined) return undefined;
    const semaphore = semaphoreToday(config, value.semaphore, own.semaphore);
    return { command: own.command, ...(semaphore === undefined ? {} : { semaphore }) };
  },
  apply: applyCommand,
  affects: onlyHere,
};

const semaphore: ItemFunctions<'semaphore'> = {
  today: (config, _workspace, { name, value }) => {
    const held = semaphoreOf(config, name);
    return held === undefined ? undefined : onlyNamed<ProposedSemaphore>({ limit: held.limit, reservation: held.reservation }, value);
  },
  apply: (config, workspace, { name, value }) => {
    if (workspaceByName(config, workspace) === undefined) return config;
    if (semaphoreOf(config, name) === undefined) return problem('semaphoreUnknown', { name });
    return { ...config, commandSemaphores: config.commandSemaphores.map((s) => (s.name === name ? { ...s, ...value } : s)) };
  },
  affects: (config, workspace, { name }) => othersOf(config, workspace).flatMap((other): AffectedWorkspace[] => {
    const names = config.comb.commands.filter((c) => resolveImpl(c, other)?.semaphore === name).map((c) => c.name);
    return names.length === 0 ? [] : [{ workspace: other, reach: { kind: 'commands', names } }];
  }),
};

// `all` becomes a list only when this workspace leaves it: a list no longer takes the workspaces added later
const scopeWith = (config: Config, workspace: string, scope: WorkspaceScope, here = inScope(scope, workspace)): WorkspaceScope =>
  (here === inScope(scope, workspace) ? scope : toggleScope(scope, workspace, here, config.comb.workspaces.map((w) => w.name)));

// An unknown language is written too, so the parser refuses it in its own words
const languageOf = (config: Config, language: string): LanguageConfig | undefined => config.editor.languages[language as LanguageId];
const withLanguage = (config: Config, language: string, change: LanguageConfig): Config =>
  ({ ...config, editor: { ...config.editor, languages: { ...config.editor.languages, [language]: { ...languageOf(config, language), ...change } } } });

type Tools = Partial<Record<string, LanguageFormatter>>; // a checker's setting has the same shape
interface ToolKind {
  read(language: LanguageConfig | undefined): Tools;
  write(tools: Tools): LanguageConfig;
  serves(language: string, tool: string): language is LanguageId;
  /** The languages the tool's arguments in `language` reach. */
  argsReach(language: LanguageId, tool: string): readonly LanguageId[];
}
interface ToolItem { language: string; tool: string; value: ProposedTool }
// Written out: one object serves both kinds, which ItemFunctions<K> of either alone would not type
interface ToolFunctions {
  today(config: Config, workspace: string, item: ToolItem): ProposedTool | undefined;
  apply(config: Config, workspace: string, item: ToolItem): Config;
  affects(config: Config, workspace: string, item: ToolItem): AffectedWorkspace[];
}
const DEFAULT_TOOL: LanguageFormatter = { enabled: true, args: [], workspaces: 'all' };

function toolItem({ read, write, serves, argsReach }: ToolKind): ToolFunctions {
  const settingOf = (config: Config, language: string, tool: string): LanguageFormatter => {
    const tools = read(languageOf(config, language));
    return (Object.hasOwn(tools, tool) ? tools[tool] : undefined) ?? DEFAULT_TOOL;
  };
  return {
    // No value for a tool that is not there: the default would equal the item, and it would be dropped as already set
    today: (config, workspace, { language, tool, value }) => {
      if (!serves(language, tool)) return undefined;
      const { enabled, args, workspaces } = settingOf(config, language, tool);
      return onlyNamed<ProposedTool>({ enabled, args, here: inScope(workspaces, workspace) }, value);
    },
    apply: (config, workspace, { language, tool, value }) => {
      if (workspaceByName(config, workspace) === undefined) return config;
      const { here, ...named } = value;
      const now = settingOf(config, language, tool);
      const next = { ...now, ...named, workspaces: scopeWith(config, workspace, now.workspaces, here) };
      return withLanguage(config, language, write({ ...read(languageOf(config, language)), [tool]: next }));
    },
    // By the keys named, never by the difference from today: an applied item still names them
    affects: (config, workspace, { language, tool, value }) => {
      if ((value.enabled === undefined && value.args === undefined) || !serves(language, tool)) return [];
      const reached = value.args === undefined ? [language] : argsReach(language, tool);
      const scopes = reached.map((id) => settingOf(config, id, tool).workspaces);
      return othersOf(config, workspace).filter((other) => scopes.some((scope) => inScope(scope, other)))
        .map((other): AffectedWorkspace => ({ workspace: other, reach: { kind: 'scope' } }));
    },
  };
}

const formatter = toolItem({
  read: (language) => language?.formatters ?? {},
  write: (formatters) => ({ formatters }),
  serves: (language, tool): language is LanguageId => isLanguageId(language) && formattersOf(language).some((id) => id === tool),
  argsReach: (language) => [language],
});
const checker = toolItem({
  read: (language) => language?.checkers ?? {},
  write: (checkers) => ({ checkers }),
  serves: (language, tool): language is LanguageId => isLanguageId(language) && checkersOf(language).some((def) => def.id === tool),
  // One process serves every language of a checker with its own server, with one set of arguments (checkerArgs, src/checkers.ts)
  argsReach: (language, tool) => {
    const def = checkersOf(language).find(({ id }) => id === tool);
    return def?.kind === 'lsp' ? def.languages : [language];
  },
});

const serverScope = (config: Config, language: string): WorkspaceScope => languageOf(config, language)?.server?.workspaces ?? 'all';
const languageServer: ItemFunctions<'languageServer'> = {
  today: (config, workspace, { language }) =>
    (isLanguageId(language) && languageDef(language).server !== undefined ? { here: inScope(serverScope(config, language), workspace) } : undefined),
  apply: (config, workspace, { language, value }) => {
    if (workspaceByName(config, workspace) === undefined) return config;
    return withLanguage(config, language, { server: { workspaces: scopeWith(config, workspace, serverScope(config, language), value.here) } });
  },
  affects: onlyHere,
};

export const SHARED_FUNCTIONS: { [K in SharedKind]: ItemFunctions<K> } = { command, semaphore, formatter, checker, languageServer };
