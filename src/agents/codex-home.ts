// The Hive's plugin in Codex's shape (#934, finding.codex-surface §10, §11). The skills go as a plugin in Codex's plugin cache, turned on by a -c
// override; each agent goes as a role file beside the plugin folder, named by another. One copy and one set of roles per plugin folder:
// each workspace's (#316). Neither the user's config.toml nor their skills are written.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import hostPaths, { join } from 'node:path';
import type { Machine, MachineInfo } from '../machine.js';

/** The plugin's name in Codex, and the prefix the skills dispatch every agent under (hive:<name>), as for Claude. */
export const CODEX_PLUGIN = 'hive';

const MARKETPLACE_PREFIX = 'agent-hive-';
const MARKETPLACE_HASH_CHARS = 8;
const PLUGIN_VERSION_DIR = 'current'; // Codex loads whatever the version folder is called (probed)
const ROLES_DIR = '.codex'; // <parent>/.codex/<folder>: beside the plugin folder, never in it, so the folder stays what Claude loads (#316)
const READ_ONLY_ROLE = 'sandbox_mode = "read-only"\n';
const AGENTS_DIR = 'agents';
const AGENT_SUFFIX = '.md';
const AGENT_FILE_MAX = 1 << 20; // an agent file is a few KiB: past this it is not one of ours
const FENCE = '---';
const AGENT_NAME = /^[a-z0-9-]+$/; // it names a file under the home and a -c key, where '.', '/' or '=' would escape or split it
const WRITING_CAPABILITIES: ReadonlySet<string> = new Set(['write', 'shell']); // #665: what Codex's workspace sandbox allows and read-only refuses
// A header with tools: and no can: (a user's own agent) keeps the role it had before #665, so it never loses Codex's read-only sandbox
const WRITING_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'Bash']);
const FLOW_BRACKETS = /^\[|\]$/g; // can: [read, write] is a YAML flow list on its one line

/** One agent of assets/plugin/agents. Codex's role uses name, description, readOnly and the body; tools and model are Claude's (#758), which
 * runs an agent with a tools line as a copy of it, and Codex's renderRole ignores both (a Claude alias has no Codex name). */
export interface AgentRole {
  name: string;
  description: string;
  readOnly: boolean;
  instructions: string;
  tools?: string[]; // #758: the tools line split and trimmed; undefined with none, which Claude reads as every tool
  model?: string; // #758: the model line as written
}

/** A TOML basic string: JSON's escapes are TOML's, except DEL, which TOML wants escaped and JSON leaves raw. */
export const tomlString = (text: string): string => JSON.stringify(text).replace(/\u007f/g, '\\u007f');

/** Where Codex reads its plugins; the user's auth and sessions stay there too. */
export const codexHome = (env: NodeJS.ProcessEnv): string => env.CODEX_HOME || join(homedir(), '.codex'); // empty is unset, as Codex reads it: never a cwd-relative tree

/** A machine's Codex home as its helper reported it (#161): absolute, or it would resolve against some process's cwd. */
export function machineCodexHome(info: Pick<MachineInfo, 'homedir' | 'codexHome'>, paths: Machine['paths']): string {
  const configured = info.codexHome?.trim();
  return configured && paths.isAbsolute(configured) ? configured : paths.join(info.homedir, '.codex');
}

/** One name per plugin folder (#316): every workspace has a marketplace of its own, and two Hives sharing a CODEX_HOME never wipe each other's
 * copy. Hex: no '.', which Codex splits -c keys on. Hashed as given, so the render's folder and the run's pluginDir name the same marketplace. */
export const marketplaceName = (pluginDir: string): string =>
  `${MARKETPLACE_PREFIX}${createHash('sha256').update(pluginDir).digest('hex').slice(0, MARKETPLACE_HASH_CHARS)}`;

const marketplaceDir = (codexHome: string, pluginDir: string, paths: Machine['paths'] = hostPaths): string =>
  paths.join(codexHome, 'plugins', 'cache', marketplaceName(pluginDir));

/** Codex's copy of a plugin folder. `paths` (#1331): the flavour of the machine both are on, where `pluginDir` is that machine's own folder. */
export const pluginCacheDir = (codexHome: string, pluginDir: string, paths: Machine['paths'] = hostPaths): string =>
  paths.join(marketplaceDir(codexHome, pluginDir, paths), CODEX_PLUGIN, PLUGIN_VERSION_DIR);

/** A plugin folder's roles (#316): <home>/plugins/<ws> -> <home>/plugins/.codex/<ws>. `paths` (#1330): the flavour of the machine the folder is on. */
export const rolesDir = (pluginDir: string, paths: Machine['paths'] = hostPaths): string => paths.join(paths.dirname(pluginDir), ROLES_DIR, paths.basename(pluginDir));

export const roleFile = (pluginDir: string, name: string, paths: Machine['paths'] = hostPaths): string => paths.join(rolesDir(pluginDir, paths), `${name}.toml`);

/** A role's config file: the agent's body as developer_instructions, read-only when it never writes, and the model the agent's tier names for
 * Codex (#1131) when there is one. AgentRole.model is Claude's line (#758) and is never written here. */
export const renderRole = (role: AgentRole, model?: string): string =>
  `developer_instructions = ${tomlString(role.instructions)}\n${role.readOnly ? READ_ONLY_ROLE : ''}${model === undefined ? '' : `model = ${tomlString(model)}\n`}`;

// Single-line `key: value` pairs, as every agent file writes its frontmatter: no YAML dependency for ten files the Hive ships
function frontmatter(lines: readonly string[]): Map<string, string> {
  return new Map(lines.flatMap((line): [string, string][] => {
    const at = line.indexOf(':');
    // an indented line belongs to a nested map or a block scalar: never a top-level key, so it cannot override the real can:
    return at < 0 || /^\s/.test(line) ? [] : [[line.slice(0, at).trim(), line.slice(at + 1).trim()]];
  }));
}

// A comma list as one frontmatter line writes it: an empty entry is no entry
const entries = (value: string): string[] => value.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');

/** One agent file's role. Codex reads name, description and whether its can: writes (#665: write or shell; dispatch, which Codex has no
 * equivalent for, never does); tools and model are kept for Claude's launch (#758). The body after the second --- is kept verbatim, a later
 * --- line included. */
export function readAgent(file: string, text: string): AgentRole {
  const lines = text.split(/\r?\n/); // a CRLF checkout too
  const end = lines[0] === FENCE ? lines.indexOf(FENCE, 1) : -1;
  if (end < 0) throw new Error(`${file}: no frontmatter between two ${FENCE} lines`);
  const fields = frontmatter(lines.slice(1, end));
  const name = fields.get('name');
  const description = fields.get('description');
  if (!name || !description) throw new Error(`${file}: its frontmatter has no name or no description`);
  if (!AGENT_NAME.test(name)) throw new Error(`${file}: its name "${name}" is not lowercase letters, digits and hyphens`);
  // #758: a line with no tool is no list, so Claude's launch never limits a session to nothing by mistake
  const listed = fields.get('tools');
  const tools = listed === undefined || entries(listed).length === 0 ? undefined : entries(listed);
  const can = fields.get('can');
  // #665: no can: says nothing, and a header that says nothing gives every tool, for every runner
  const readOnly = can !== undefined
    ? !entries(can.replace(FLOW_BRACKETS, '')).some((capability) => WRITING_CAPABILITIES.has(capability))
    : tools !== undefined && !tools.some((tool) => WRITING_TOOLS.has(tool));
  const model = fields.get('model');
  return {
    name, description, readOnly, instructions: lines.slice(end + 1).join('\n'),
    ...(tools === undefined ? {} : { tools }), ...(model ? { model } : {}), // absent keys, never undefined ones: a run's argv reads their presence
  };
}

// Sorted: readdir's order differs between macOS and Linux
const agentFiles = (names: readonly string[]): string[] => names.filter((file) => file.endsWith(AGENT_SUFFIX)).sort();
const agentFileNames = (source: string): string[] => agentFiles(readdirSync(join(source, AGENTS_DIR)));
const readRole = (source: string, file: string): AgentRole => readAgent(file, readFileSync(join(source, AGENTS_DIR, file), 'utf8'));

/** Every agent of the plugin at `source`, sorted by file name. Synchronous, since launch is. */
export function agentRoles(source: string): AgentRole[] {
  return agentFileNames(source).map((file) => readRole(source, file));
}

/** agentRoles through a machine (#1331): the agents of a plugin folder on a disk this process cannot read. */
export async function machineRoles({ fs, paths }: Pick<Machine, 'fs' | 'paths'>, pluginDir: string): Promise<AgentRole[]> {
  const dir = paths.join(pluginDir, AGENTS_DIR);
  const files = agentFiles(await fs.readdir(dir));
  return Promise.all(files.map(async (file) => readAgent(file, await fs.readFile(paths.join(dir, file), { maxBytes: AGENT_FILE_MAX, encoding: 'utf8' }))));
}

/** Codex's copy of one plugin folder and its roles' files (#934, #316): wiped and rewritten on every render of the folder, so a skill or an agent
 * it no longer has stops existing. Nothing else under CODEX_HOME is touched. `models` maps an agent's file name to the model its tier names for
 * Codex (#1131), resolved by the render from the source: the folder's own model: lines are Claude's. */
export async function prepareCodexWorkspace(dir: string, env: NodeJS.ProcessEnv, models: ReadonlyMap<string, string>): Promise<void> {
  const cache = pluginCacheDir(codexHome(env), dir);
  await rm(cache, { recursive: true, force: true });
  await cp(dir, cache, { recursive: true }); // creates plugins/cache/<marketplace>/hive on the way
  const roles = rolesDir(dir);
  await rm(roles, { recursive: true, force: true });
  await mkdir(roles, { recursive: true });
  await Promise.all(agentFileNames(dir).map((file) => {
    const role = readRole(dir, file);
    return writeFile(roleFile(dir, role.name), renderRole(role, models.get(file)));
  }));
}

/** A removed workspace's Codex copy and roles (#316): its whole marketplace, found by hashing the folder it had. Never by the agent-hive- prefix:
 * another Hive may share this CODEX_HOME. */
export async function removeCodexWorkspace(dir: string, env: NodeJS.ProcessEnv): Promise<void> {
  await rm(marketplaceDir(codexHome(env), dir), { recursive: true, force: true });
  await rm(rolesDir(dir), { recursive: true, force: true });
}
