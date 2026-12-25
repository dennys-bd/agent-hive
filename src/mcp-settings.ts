// The `mcp` key of hive.config.json (#333), out of config.ts, which is over 400 lines: the optional Hive tools turned off and the external
// MCP servers every run of their scope gets. The problem comes back as a `ConfigProblem`.
import path from 'node:path';
import type { RunMcpServer } from './agents/runner.js';
import { type ConfigProblem, isProblem, problem } from './reason.js';
import { type Credentials, type ExternalMcpServer, type McpSettings, OPTIONAL_TOOLS, type OptionalTool } from './types.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
// A key of Claude's mcpServers, a segment of Codex's mcp_servers.<name> TOML path (no dot) and of Claude's mcp__<name>__* tool names
const SERVER_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const HIVE_SERVER = 'hive'; // the Hive's own server's name
const HEADER_NAME = /^[A-Za-z0-9-]+$/;
const LOOPBACK_HOSTS = ['127.0.0.1', '[::1]', 'localhost'];
const URL_PROTOCOLS = ['http:', 'https:']; // Claude's http type and Codex's url both speak Streamable HTTP

function parseOff(raw: unknown): OptionalTool[] | ConfigProblem {
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === 'string')) return problem('toolNames', { field: 'mcp.off' });
  const bad = raw.find((name) => !OPTIONAL_TOOLS.includes(name as OptionalTool));
  if (bad !== undefined) return problem('toolOff', { field: 'mcp.off', tool: bad, values: OPTIONAL_TOOLS.join(', ') });
  return [...new Set(raw as OptionalTool[])];
}

// A command server's argv, never a shell string; no leading '-', since the probe spawns it and an agent runs it
function commandPart(raw: Record<string, unknown>, field: string, platform: NodeJS.Platform): { command: string; args: string[] } | ConfigProblem {
  const { command, args = [] } = raw;
  if (typeof command !== 'string' || command.trim() === '' || command.startsWith('-')) return problem('mcpCommand', { field: `${field}.command` });
  // A relative path would resolve inside a task's worktree, whose files the task's own agent can write. Windows (#642) separates with \ too,
  // and C:x is relative to drive C:'s current folder, so a drive prefix counts as a path there
  const isWin32 = platform === 'win32';
  const hasSeparator = isWin32 ? /[\\/]|^[A-Za-z]:/.test(command) : command.includes('/');
  if (hasSeparator && !(isWin32 ? path.win32 : path.posix).isAbsolute(command)) return problem('mcpCommandPath', { field: `${field}.command` });
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) return problem('arrayOfStrings', { field: `${field}.args` });
  if (raw.authHeader !== undefined) return problem('mcpHeaderUrlOnly', { field: `${field}.authHeader` });
  return { command, args: args as string[] };
}

function urlPart(raw: Record<string, unknown>, field: string): { url: string; authHeader?: string } | ConfigProblem {
  const { url, authHeader } = raw;
  if (typeof url !== 'string' || !URL.canParse(url) || !URL_PROTOCOLS.includes(new URL(url).protocol)) return problem('mcpUrl', { field: `${field}.url` });
  const { username, password, protocol, hostname } = new URL(url);
  if (username !== '' || password !== '') return problem('mcpUrlUser', { field: `${field}.url` });
  if (authHeader !== undefined && protocol === 'http:' && !LOOPBACK_HOSTS.includes(hostname)) return problem('mcpUrlHttps', { field: `${field}.url` });
  if (authHeader !== undefined && (typeof authHeader !== 'string' || !HEADER_NAME.test(authHeader))) return problem('mcpHeader', { field: `${field}.authHeader` });
  return { url, ...(authHeader === undefined ? {} : { authHeader }) };
}

function parseServer(raw: unknown, field: string, workspaces: readonly string[], platform: NodeJS.Platform): ExternalMcpServer | ConfigProblem {
  if (!isRecord(raw)) return problem('mcpServer', { field });
  const { name, workspace, on } = raw;
  if (typeof name !== 'string' || !SERVER_NAME.test(name) || name === HIVE_SERVER) return problem('mcpName', { field: `${field}.name` });
  if (('command' in raw) === ('url' in raw)) return problem('mcpCommandOrUrl', { field });
  const part = 'command' in raw ? commandPart(raw, field, platform) : urlPart(raw, field);
  if (isProblem(part)) return part;
  if (workspace !== null && typeof workspace !== 'string') return problem('mcpWorkspace', { field: `${field}.workspace` });
  // The form never sends mcp, so a workspace rename cannot carry the scope along: the save is refused, naming the server
  if (workspace !== null && !workspaces.includes(workspace)) return problem('mcpWorkspaceGone', { field: 'mcp.servers', name, workspace });
  if (typeof on !== 'boolean') return problem('trueOrFalse', { field: `${field}.on` });
  return { name, ...part, workspace, on };
}

/** The parsed key, or the first problem as a `ConfigProblem`. `workspaces`: the Comb's workspace names. `platform`: the daemon's (process.platform at the call site), which decides what an absolute command path is (#642). */
export function parseMcp(raw: unknown, workspaces: readonly string[], platform: NodeJS.Platform): McpSettings | ConfigProblem {
  if (!isRecord(raw)) return problem('mcp', { field: 'mcp' });
  const off = parseOff(raw.off);
  if (isProblem(off)) return off;
  if (!Array.isArray(raw.servers)) return problem('array', { field: 'mcp.servers' });
  const parsed = raw.servers.map((server: unknown, i) => parseServer(server, `mcp.servers[${i}]`, workspaces, platform));
  const found = parsed.find(isProblem);
  if (found !== undefined) return found;
  const servers = parsed as ExternalMcpServer[];
  const twice = servers.findIndex((s, i) => servers.findIndex((t) => t.name === s.name) !== i);
  return twice < 0 ? { off, servers } : problem('unique', { field: `mcp.servers[${twice}].name` });
}

// The stored value, only an own key: a server named constructor must not read Object.prototype's
const storedValue = (credentials: Credentials, name: string): string | undefined =>
  (credentials.mcp && Object.hasOwn(credentials.mcp, name) ? credentials.mcp[name].value : undefined);

/** A server as a run (or the probe) receives it: a URL server's header only with authHeader and a stored value. */
export function runServer(server: ExternalMcpServer, credentials: Credentials): RunMcpServer {
  if ('command' in server) return { name: server.name, command: server.command, args: server.args };
  const value = server.authHeader === undefined ? undefined : storedValue(credentials, server.name);
  return { name: server.name, url: server.url, ...(server.authHeader !== undefined && value !== undefined ? { header: { name: server.authHeader, value } } : {}) };
}

/** The servers a run of `workspace` gets: switched on, scoped to every workspace or to this one, in config order. */
export const serversFor = (mcp: McpSettings, credentials: Credentials, workspace: string): RunMcpServer[] =>
  mcp.servers.filter((s) => s.on && (s.workspace === null || s.workspace === workspace)).map((s) => runServer(s, credentials));
