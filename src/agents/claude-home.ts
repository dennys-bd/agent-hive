// Claude Code's own files (#924, out of hooks-settings.ts and worker-lsp.ts): the hooks settings every run's --settings reads, the MCP
// config each run's --mcp-config reads, the language-server plugin its LSP tool reads at launch (#803), and the shim (#696).
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENTS } from '../agents.js';
import { hookCommand, hooksPath, MCP_ROUTE, statusCommand, STOP_HOOK_TIMEOUT_S } from '../hooks-settings.js';
import { SECRET_HEADER } from '../secret.js';
import { posixShell } from '../posix-shell.js';
import { installShim } from '../shim.js';
import type { LspServers, McpServer, RunMcpServer } from './runner.js';

export const HOOK_EVENTS: readonly string[] = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'StopFailure', 'SessionEnd', // StopFailure: #805, fire-and-forget
];
const MCP_TOOLS_ALLOW = 'mcp__hive__*'; // Claude Code names the tools mcp__<server>__<tool>; allowed so no call stops at a permission prompt
export const CLAUDE_FORM_TOOL = 'AskUserQuestion'; // #1284: Claude Code's question form, as its hooks name it
// #1261: Claude Code's built-in plan sidebar (checked on 2.1.353), which a server-side rollout turns on. It answers a prompt that holds "plan" with a
// note asking for a draft and for nothing else until the user replies, so a plan stage would stop there. Renamed upstream, this id has no effect
const PLAN_SIDEBAR_PLUGIN = 'cc-plugin-plan@builtin';
const LSP_MANIFEST = { name: 'hive-lsp', description: 'The language servers the Hive installed, for this workspace (#803)', version: '1.0.0' };

type ClaudeMcpEntry = { type: 'http'; url: string; headers?: Record<string, string> } | { type: 'stdio'; command: string; args: string[] };
export interface McpConfig {
  mcpServers: Record<string, ClaudeMcpEntry>;
}

// Every file here as the Hive always wrote it: two-space JSON and a final newline
const asFile = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

interface HooksSettings {
  hooks: Record<string, unknown[]>; statusLine: { type: 'command'; command: string }; permissions: { allow: string[] };
  enabledPlugins?: Record<string, boolean>; // #1261: only while the plan sidebar is off
}

/** planSidebar true writes nothing about it, so the user's own Claude Code settings decide (#1261). */
export function renderHooksSettings(port: number, planSidebar: boolean): HooksSettings {
  const command = hookCommand(port);
  const stop = { type: 'command', command: hookCommand(port, STOP_HOOK_TIMEOUT_S), timeout: STOP_HOOK_TIMEOUT_S }; // #268
  const hooks = Object.fromEntries(
    HOOK_EVENTS.map((event) => [
      event,
      // Bash: the PR safety net (#207). The question form: its end is the only hook that tells the user answered (#1284)
      [{ ...(event === 'PostToolUse' ? { matcher: `Bash|${CLAUDE_FORM_TOOL}` } : {}), hooks: [event === 'Stop' ? stop : { type: 'command', command }] }],
    ]),
  );
  // --settings precedence replaces the user's own status line inside the workers; the reply keeps the tab useful
  return {
    hooks, statusLine: { type: 'command', command: statusCommand(port) }, permissions: { allow: [MCP_TOOLS_ALLOW] },
    ...(planSidebar ? {} : { enabledPlugins: { [PLAN_SIDEBAR_PLUGIN]: false } }),
  };
}

/** The worker's MCP config: the Hive's own server over HTTP, the pty id (the identity the hooks use too) and this boot's secret as
 *  literal headers (#99, #467). Claude Code documents ${VAR} expansion in .mcp.json headers, but nothing for a file passed with
 *  --mcp-config, so the value itself goes in. */
export function renderMcpConfig(port: number, ptyId: string, secret: string): McpConfig {
  return { mcpServers: { hive: { type: 'http', url: `http://127.0.0.1:${port}${MCP_ROUTE}`, headers: { 'x-hive-pty': ptyId, [SECRET_HEADER]: secret } } } };
}

// #333: a command as stdio, a URL as http with its header; its tools go through Claude Code's own permission prompts (MCP_TOOLS_ALLOW names hive only)
const externalEntry = (server: RunMcpServer): ClaudeMcpEntry => ('command' in server
  ? { type: 'stdio', command: server.command, args: [...server.args] }
  : { type: 'http', url: server.url, ...(server.header ? { headers: { [server.header.name]: server.header.value } } : {}) });

/** A run's MCP config file (#924): the Hive's server unless a local session (#587), then every external server of its workspace (#333). */
export const claudeMcpConfig = ({ port, ptyId, secret, withHive, external }: McpServer): string => asFile({
  mcpServers: { ...(withHive ? renderMcpConfig(port, ptyId, secret).mcpServers : {}), ...Object.fromEntries(external.map((s) => [s.name, externalEntry(s)])) },
});

/** A workspace's language-server plugin (#803): its manifest and its .lsp.json, each path relative to the plugin's folder. */
export const claudeLspPlugin = (servers: LspServers): { path: string; content: string }[] => [
  { path: join('.claude-plugin', 'plugin.json'), content: asFile(LSP_MANIFEST) },
  { path: '.lsp.json', content: asFile(servers) },
];

/** Claude's files in the home for `port` (#924): hooks.json, what --settings points every run at, and its shim (#696). Rewritten on every boot:
 * upgrading the Hive changes what every worker gets. */
export async function prepareClaudeHome(home: string, port: number, planSidebar: boolean): Promise<void> {
  await writeFile(hooksPath(home), asFile(renderHooksSettings(port, planSidebar)));
  await installShim(home, AGENTS.claude, { platform: process.platform, sh: posixShell().shell }); // #645: the .cmd twin on win32
}
