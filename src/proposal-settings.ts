// What a session reads of its workspace's settings (#1407). Written field by field, never a config with keys removed: a key added to the
// config later stays out until someone puts it here. An env leaves by its names, and another workspace by its name alone.
import { inScope } from './languages.js';
import { sentItem } from './proposal-items.js';
import { resolveImpl } from './run-commands.js';
import { definitionsOf, valueFor, type ValueSource, valueSource, type Variable } from './template-variables.js';
import type {
  CheckerId, Command, CommandSemaphore, Config, EditorConfig, FormatterId, LanguageChecker, LanguageFormatter, LanguageId, ProposalFile, ProposedItem, VariableValue, Workspace,
} from './types.js';

/** here: whether this workspace is in the tool's scope. */
interface ToolSetting<T> { tool: T; enabled: boolean; args: string[]; here: boolean }
interface CommandSetting {
  name: string; menu: boolean; timeout?: string; env: string[]; // names only
  line?: { command: string; semaphore?: string; shared: boolean }; // what runs here; shared: the line of every workspace without its own
  hasSharedLine: boolean; otherWorkspaces: string[]; // those with a line of their own
}
interface LanguageSetting {
  language: LanguageId; server?: { here: boolean };
  formatters: ToolSetting<FormatterId>[]; checkers: ToolSetting<CheckerId>[]; custom: { name: string; extensions: string[]; here: boolean }[];
}
type VariableSetting = Omit<Variable, 'default'> & { value: VariableValue; source: ValueSource };

/** What hive_settings answers. A missing key has no value. */
export interface WorkspaceSettings {
  workspace: string;
  setup?: string; teardown?: string; setupTimeout?: string; teardownTimeout?: string;
  baseBranch?: { value: string; source: 'workspace' | 'global' };
  nestedRepos: string[];
  notNestedRepos: string[]; // paths the user dismissed
  env: string[]; // names only
  variables: VariableSetting[];
  commands: CommandSetting[];
  semaphores: CommandSemaphore[];
  editor: LanguageSetting[];
  pending?: { at: string; items: ProposedItem[] };
}

const textsOf = ({ setup, teardown, setupTimeout, teardownTimeout }: Workspace): Pick<WorkspaceSettings, 'setup' | 'teardown' | 'setupTimeout' | 'teardownTimeout'> => ({
  ...(setup === undefined ? {} : { setup }), ...(teardown === undefined ? {} : { teardown }),
  ...(setupTimeout === undefined ? {} : { setupTimeout }), ...(teardownTimeout === undefined ? {} : { teardownTimeout }),
});

function baseBranchOf(config: Config, workspace: Workspace): Pick<WorkspaceSettings, 'baseBranch'> {
  if (workspace.baseBranch !== undefined) return { baseBranch: { value: workspace.baseBranch, source: 'workspace' } };
  return config.baseBranch === undefined ? {} : { baseBranch: { value: config.baseBranch, source: 'global' } };
}

function variablesOf(config: Config, workspace: Workspace, hive: readonly Variable[]): VariableSetting[] {
  const levels = { variables: workspace.variables, globals: config.variables };
  return definitionsOf(hive, config.variableDefinitions).map((variable) => {
    const { default: _default, ...definition } = variable;
    return { ...definition, value: valueFor(variable, levels), source: valueSource(variable, levels) };
  });
}

function commandOf(command: Command, workspace: string): CommandSetting {
  const { name, menu, timeout, env, impls } = command;
  const line = resolveImpl(command, workspace);
  const semaphore = line?.semaphore === undefined ? {} : { semaphore: line.semaphore };
  return {
    name, menu, ...(timeout === undefined ? {} : { timeout }), env: Object.keys(env),
    ...(line === undefined ? {} : { line: { command: line.command, ...semaphore, shared: line.workspace === null } }),
    hasSharedLine: impls.some((impl) => impl.workspace === null),
    otherWorkspaces: impls.flatMap((impl) => (impl.workspace === null || impl.workspace === workspace ? [] : [impl.workspace])),
  };
}

const toolsOf = <T extends string>(tools: Partial<Record<T, LanguageFormatter | LanguageChecker>>, workspace: string): ToolSetting<T>[] =>
  (Object.keys(tools) as T[]).flatMap((tool) => {
    const set = tools[tool];
    return set === undefined ? [] : [{ tool, enabled: set.enabled, args: [...set.args], here: inScope(set.workspaces, workspace) }];
  });

const editorOf = ({ languages }: EditorConfig, workspace: string): LanguageSetting[] =>
  (Object.keys(languages) as LanguageId[]).map((language) => {
    const { server, formatters = {}, checkers = {}, custom = [] } = languages[language] ?? {};
    return {
      language, ...(server === undefined ? {} : { server: { here: inScope(server.workspaces, workspace) } }),
      formatters: toolsOf<FormatterId>(formatters, workspace), checkers: toolsOf<CheckerId>(checkers, workspace),
      custom: custom.map(({ name, extensions, workspaces }) => ({ name, extensions: [...extensions], here: inScope(workspaces, workspace) })), // never its command: no item sets one
    };
  });

/** The settings a session of `workspace` may read. hive: the Hive's own variable definitions; file: the workspace's proposal file. */
export function workspaceSettings(config: Config, workspace: Workspace, hive: readonly Variable[], file: ProposalFile): WorkspaceSettings {
  const { name, nestedRepos, notNestedRepos, env } = workspace;
  const { proposal } = file;
  return {
    workspace: name, ...textsOf(workspace), ...baseBranchOf(config, workspace),
    nestedRepos: [...nestedRepos], notNestedRepos: [...notNestedRepos], env: Object.keys(env),
    variables: variablesOf(config, workspace, hive),
    commands: config.comb.commands.map((command) => commandOf(command, name)),
    semaphores: config.commandSemaphores.map((semaphore) => ({ ...semaphore })),
    editor: editorOf(config.editor, name),
    // A save replaces the whole proposal, so a session needs what is still pending in the shape it would send
    ...(proposal === undefined ? {} : { pending: { at: proposal.at, items: proposal.items.filter((item) => !item.applied).map(sentItem) } }),
  };
}
