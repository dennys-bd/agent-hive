// Claude Code behind the runner contract (#924): the argv every run of it gets, and the modules that know its home, its transcripts and its
// plan limits. The argv is the one the Hive always passed, word for word: its own flags as [flag, value] pairs, every other word plain.
import { CLAUDE_FORM_TOOL, claudeLspPlugin, claudeMcpConfig, prepareClaudeHome } from './claude-home.js';
import { markForm, questionsText } from './question-form.js';
import { mcpConfigPattern } from '../hooks-settings.js';
import { parseRateLimits, readPlanLimits } from './claude-limits.js';
import { countMessages, ownsTranscript, readTranscript, sessionFiles, transcriptDir } from './claude-transcript.js';
import { isRecord } from '../rate-limits.js';
import { AccountError } from '../account-env.js';
import type { AccountCtx, AgentRun, AgentRunner, HeadlessRun, LaunchArg } from './runner.js';

const MODEL_FLAG = '--model'; // what a stage's modelo is passed behind, as typed (#516)
const PROTOCOL_FLAG = '--append-system-prompt-file'; // the Hive's protocol (#167): appended to Claude Code's own system prompt, never replacing it
const AGENT_FLAG = '--agent'; // #257: the plugin agent a free session runs as, hive:<name>
const AGENTS_FLAG = '--agents'; // #758: a session-only agent, which wins over the plugin's of the same name
const TOOLS_FLAG = '--tools'; // #758: limits only the built-in tools; MCP servers stay
const MCP_PREFIX = 'mcp__';

// #257: before the model, as the dialog's runs line shows it. #758: an agent run as the session filters the session's tools by its tools line,
// MCP servers included, so hive_done was gone. Such an agent runs as a copy with no tools and its built-in ones go to --tools=, one word: an
// entry starting with - (the file is the user's to edit) never becomes a flag, and --agent right after ends --tools' list of values. Not copied, since no agent of the plugin sets them: disallowedTools, permissionMode, skills, hooks,
// mcpServers, maxTurns. The rendered plugin file keeps its tools, so the agent dispatched as a subagent never gets hive_done
function agentWords({ specializedAgent: agent }: AgentRun): string[] {
  if (agent === undefined) return [];
  if (agent.tools === undefined) return [AGENT_FLAG, agent.name];
  const copy = { description: agent.description, prompt: agent.instructions, ...(agent.model === undefined ? {} : { model: agent.model }) };
  const builtIn = agent.tools.filter((tool) => !tool.startsWith(MCP_PREFIX)).join(',');
  return [AGENTS_FLAG, JSON.stringify({ [agent.name]: copy }), `${TOOLS_FLAG}=${builtIn}`, AGENT_FLAG, agent.name];
}

const flag = (name: string, value: string | undefined): LaunchArg[] => (value === undefined ? [] : [[name, value]]);

// The Hive's own flags in the order the command line always had them: --settings right after --mcp-config ends that flag's list of values,
// or the plugin dir or the prompt would be read as a second config. The workspace's language servers (#803) are a second --plugin-dir
const hiveFlags = (run: AgentRun): LaunchArg[] => [
  ...flag('--mcp-config', run.mcpPath), ...flag('--settings', run.hooksPath), ...flag('--plugin-dir', run.pluginDir),
  ...flag('--plugin-dir', run.lspPluginDir), ...flag(PROTOCOL_FLAG, run.protocolPath),
];

// new: the Hive generated the id; resume: the session's own. No session at all leaves the choice to Claude Code
const sessionWords = (session: AgentRun['session']): string[] =>
  (session === undefined ? [] : [session.resume ? '--resume' : '--session-id', session.id]);

// #587: the source resumed as a new session under the id the reducer chose, so the new transcript and its SessionStart carry that id; the
// dialog's name as the fork's own title, `--name=` so a name starting with `-` is never an option
const copyWords = (from: string, id: string, name: string | undefined): string[] =>
  ['--resume', from, '--fork-session', '--session-id', id, ...(name === undefined ? [] : [`--name=${name}`])];

const READ_ONLY_TOOLS = 'Read,Grep,Glob'; // #877: an evaluation reads the worktree; no Bash, Edit or Write, so nothing in it changes

// #330: the prompt on stdin, the answer as JSON under the schema. --tools "" leaves no tool, --strict-mcp-config with no --mcp-config no MCP
// server, and nothing of the run is kept or offered as a slash command. #877: readOnlyTools gives the read tools alone, and --restricted,
// since the run starts in a worktree whose own .claude/settings.json would otherwise load: its hooks would run, its env (an
// ANTHROPIC_BASE_URL) apply, so the work under evaluation would steer its judge. --restricted skips them and keeps the reads to the cwd; it
// also loads no CLAUDE.md of the worktree's, which the evaluation's prompts point the agent at instead (--setting-sources user does the same)
const toolWords = (run: HeadlessRun): string[] => (run.readOnlyTools ? ['--tools', READ_ONLY_TOOLS, '--restricted'] : ['--tools', '']);
// #474: the tester's MCP config, right after --strict-mcp-config, so that flag keeps every other server out. --tools '' still offers no
// built-in tool, so the file and shell tools stay denied
const mcpWords = (run: HeadlessRun): string[] => (run.mcpConfig === undefined ? [] : [
  '--mcp-config', run.mcpConfig, ...(run.allowedTools === undefined || run.allowedTools.length === 0 ? [] : ['--allowedTools', run.allowedTools.join(' ')]),
]);
const headless = (run: HeadlessRun): string[] => [
  '-p', '--output-format', 'json', '--json-schema', run.schema, ...toolWords(run), '--strict-mcp-config', ...mcpWords(run), '--no-session-persistence',
  '--disable-slash-commands', ...(run.model === undefined ? [] : [MODEL_FLAG, run.model]),
];

// #956: no selection is the machine's login, so the store is not read and nothing is set (an inherited token stays the user's). The token
// is not checked before the spawn: Claude fails closed on a bad one (spike A7). The refusal carries no reason, so no name reaches a log
async function claudeAccountEnv(ctx: AccountCtx): Promise<{ env: Record<string, string>; account?: string }> {
  if (ctx.selected === undefined) return { env: {} };
  const { claude } = await ctx.credentials();
  if (claude === undefined || !Object.hasOwn(claude, ctx.selected) || claude[ctx.selected].token === '') throw new AccountError('claude', 'missing');
  return { env: { CLAUDE_CODE_OAUTH_TOKEN: claude[ctx.selected].token }, account: ctx.selected };
}

// #330: -p --output-format json prints one result object. Under --json-schema the answer is its structured_output (an object, or its text);
// without it, the text is its result. An error result is no answer
function headlessAnswer(stdout: string): string | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(json) || json.is_error === true) return undefined;
  const { structured_output: structured, result } = json;
  if (typeof structured === 'string') return structured;
  if (structured !== undefined && structured !== null) return JSON.stringify(structured);
  return typeof result === 'string' && result !== '' ? result : undefined;
}

export const claudeRunner: AgentRunner = {
  // CLAUDECODE: a Hive started from inside Claude Code would stop the child from starting; CLAUDE_CODE_CHILD_SESSION turns its transcript off
  hostEnv: ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION'],
  promptFlag: undefined, // the prompt is its last positional word
  launch: (run) => [...hiveFlags(run), ...run.extraArgs, ...agentWords(run), ...(run.model === undefined ? [] : [MODEL_FLAG, run.model]), ...sessionWords(run.session)],
  copy: (run, from, name) => (run.session === undefined ? undefined : [...hiveFlags(run), ...run.extraArgs, ...copyWords(from, run.session.id, name)]),
  copyNotice: 'prompt', // the notice is the fork's first prompt (#587)
  clear: () => undefined, // a clear is /clear typed inside the session (SessionStart source=clear): there is no argv to render
  headlessMcp: true,
  headless,
  headlessAnswer: (stdout) => headlessAnswer(stdout),
  headlessPrompt: (prompt) => prompt, // the schema rides --json-schema
  headlessEnv: () => ({}),
  accountEnv: (ctx) => claudeAccountEnv(ctx),
  strayPattern: (ptyId) => mcpConfigPattern(ptyId), // its --mcp-config path holds the pty id (#696)
  runEnv: () => ({}), // the secret is in its MCP file (0600) and curl's header file
  runFiles: () => [], // its protocol rides --append-system-prompt-file
  hookPayload: (raw) => markForm(raw, [CLAUDE_FORM_TOOL], questionsText), // the reducer's hook rules are Claude Code's own events (#928); only the form is marked (#1284)
  // Arrows on purpose: registry.ts sits in import cycles with usage.ts and transcript.ts, and an arrow reads the binding at call time
  prepareHome: (home, port, planSidebar, install) => prepareClaudeHome(home, port, planSidebar, install),
  mcpConfig: (server) => claudeMcpConfig(server),
  lspPlugin: (servers) => claudeLspPlugin(servers),
  transcriptDir: (machine, cwd) => transcriptDir(machine, cwd),
  ownsTranscript: (machine, path, cwd, sessionId) => ownsTranscript(machine, path, cwd, sessionId),
  sessionFiles: (machine, cwd, id) => Promise.resolve(sessionFiles(machine, cwd, id)),
  readTurn: (machine, path, since) => readTranscript(machine, path, since),
  countMessages: (machine, path) => countMessages(machine, path),
  planLimits: (deps) => readPlanLimits(deps),
  statusLimits: (body, now) => parseRateLimits(body, new Date(now)),
};
