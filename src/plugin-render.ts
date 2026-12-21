// Each workspace's plugin (#316): <home>/plugins/<workspace>/, the shipped plugin overlaid with the version of each Hive item the workspace uses
// and with the user's own Hive items, every .liquid file rendered with the workspace's values. Every agent run of the workspace loads it, and no
// run loads anything else (#317): a shipped skill is a template, loadable only once rendered. Shaped like worker-lsp.ts: one queued writer,
// dir() with no I/O, and ready() for the launches to wait on.
import { readdirSync } from 'node:fs';
import { access, cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareCodexWorkspace, removeCodexWorkspace } from './agents/codex-home.js';
import { copilotPluginDir, prepareCopilotWorkspace, removeCopilotWorkspace } from './agents/copilot-plugin.js';
import { mainFiles } from './custom-versions.js';
import { renderWorkspaceOf } from './fork.js';
import { HIVE_VARIABLES_FILE, readHiveVariables } from './hive-variables.js';
import { HIVE_ORIGIN, listFiles, versionFiles } from './item-sources.js';
import { readCatalogue } from './items-catalogue.js';
import type { Logger } from './log.js';
import { deliveredHeader, deliveredName, hasCapabilities, hasDeclarations, type ParsedTemplate, parseTemplate, type RenderResult, renderTemplate, type RenderWorkspace } from './template.js';
import { PLUGIN_ROOT } from './template-refs.js';
import { hasTier, TIER_ONLY_FOR_SUBAGENTS } from './template-tier.js';
import type { AgentId, CatalogueItem, Tier, TierCells, VariableDefinition, VariableValue, Workspace } from './types.js';

export const PLUGINS_DIR = 'plugins'; // <home>/plugins/<workspace>
const DIR_MODE = 0o700; // under the home, this user's only
const TMP_PREFIX = '.tmp-';
const OLD_PREFIX = '.old-';
const LIQUID_SUFFIX = '.liquid';
const MD_SUFFIX = '.md';
const GONE = { recursive: true, force: true } as const;
const SKILLS_PREFIX = 'skills/';

/** What a write reads of the config: each workspace's name, its values (#621), its checkout for the catalogue, and what its built-ins are read
 * from (#742): its fork, base branch and nested repos, the config's base branch and the GitLab hosts (#1044); and each agent's tier cells
 * (#1131), which every Settings save hands in. Config satisfies it. */
export interface RenderConfig {
  baseBranch?: string;
  gitlabHosts: string[];
  variables: Record<string, VariableValue>;
  variableDefinitions: Record<string, VariableDefinition>; // #1262
  agentTiers: Record<AgentId, TierCells>;
  comb: { workspaces: readonly Pick<Workspace, 'name' | 'path' | 'variables' | 'fork' | 'baseBranch' | 'nestedRepos'>[] };
}

export interface PluginRenderDeps {
  home: string;
  pluginSource: string; // assets/plugin
  log: Pick<Logger, 'error'>;
  env?: NodeJS.ProcessEnv; // CODEX_HOME; a test passes its own
}
/** dir()'s refusal (#317): the workspace has no plugin folder, since the config does not have it or every write of it failed. Its message names
 * the workspace only, never a path. */
export class NoPluginFolderError extends Error {
  constructor(workspace: string) {
    super(`workspace ${workspace} has no plugin folder`);
    this.name = 'NoPluginFolderError';
  }
}

export interface PluginRender {
  write(config: RenderConfig, only?: readonly string[]): Promise<void>; // queued, never rejects; `only` limits it to those workspaces and skips the sweep
  dir(workspace: string): string; // <home>/plugins/<ws> once a write or an earlier boot left it, else NoPluginFolderError; no I/O
  ready(): Promise<void>; // settles when every write queued so far has
}

/** A workspace's folder, its name encoded as its protocol folder's is. No I/O. Throws for a name that would leave <home>/plugins or take a dot
 * entry's place (.codex, .tmp-*, .old-*): the config's name rule already refuses both, but this path is also what a write removes. */
export function pluginRenderPath(home: string, workspace: string): string {
  const name = encodeURIComponent(workspace);
  if (name === '' || name.startsWith('.')) throw new Error('workspace name outside the plugins folder');
  return join(home, PLUGINS_DIR, name);
}

// The class only: an fs error's message holds the home's path
const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

// A folder entry's workspace; undefined for a dot entry or a name no workspace encodes to
function workspaceOf(entry: string): string | undefined {
  if (entry.startsWith('.')) return undefined;
  try {
    const name = decodeURIComponent(entry);
    return encodeURIComponent(name) === entry ? name : undefined;
  } catch {
    return undefined;
  }
}

// The workspaces an earlier boot left a folder for: they count as the previous folder, for dir() and for a write that fails. Synchronous: the
// server creates the render synchronously, and a launch may ask dir() before the first write
function existingFolders(root: string): Set<string> {
  try {
    return new Set(readdirSync(root).flatMap((entry) => workspaceOf(entry) ?? []));
  } catch {
    return new Set(); // no <home>/plugins yet
  }
}

// Each Hive item's version for `workspace` over the shipped copy in `tmp`: a skill's folder whole, an agent's main file under both its names, so
// a version's <name>.md.liquid never sits beside a shipped <name>.md. The original is already there, and a user-created item with no version
// listing the workspace is not delivered
async function overlay(home: string, tmp: string, items: readonly CatalogueItem[], workspace: string): Promise<void> {
  for (const item of items) {
    const version = item.origin === HIVE_ORIGIN ? item.versions.find((v) => v.workspaces.includes(workspace)) : undefined;
    if (version === undefined) continue;
    const files = await versionFiles(home, item, version.name);
    if (item.kind === 'skill') {
      const target = join(tmp, 'skills', item.name);
      await rm(target, GONE);
      if (files.paths.length > 0) await cp(files.dir, target, { recursive: true });
      continue;
    }
    const main = mainFiles('specialist', item.name);
    const agents = join(tmp, 'agents');
    for (const name of main) await rm(join(agents, name), { force: true });
    await mkdir(agents, { recursive: true });
    for (const path of files.paths.filter((p) => main.includes(p))) await cp(join(files.dir, path), join(agents, path));
  }
}

// The item a template belongs to, as the path a failure removes: a skill is its whole folder, anything else its own file
function itemPath(path: string): string {
  const parts = path.split('/');
  return parts[0] === 'skills' && parts.length > 2 ? `skills/${parts[1]}` : path;
}

// A plain .md is not Liquid: only its header changes (variables and basedOn out, an agent's tools line in), so a body that shows `{{ x }}` is
// delivered as written
const stripHeader = (parsed: ParsedTemplate, model: string | undefined): RenderResult =>
  parsed.errors.length > 0 ? { ok: false, errors: parsed.errors } : { ok: true, text: `${deliveredHeader(parsed, model)}${parsed.body}` };

// The placeholder for the folder the text is delivered in (#446): split/join, since a replace string would read a `$` in the path as a pattern
const rooted = (text: string, dir: string): string => text.split(PLUGIN_ROOT).join(dir);

const AGENTS_PREFIX = 'agents/';
// #338: declarations must not reach Claude Code; #665: an agent's can: must reach it as a tools line, or Claude gives it every tool; #1131: an
// agent's tier must reach no CLI. can: and tier: mean nothing in a skill, so only an agents/ file counts
const needsDelivery = (path: string, parsed: ParsedTemplate): boolean =>
  hasDeclarations(parsed.header) || (path.startsWith(AGENTS_PREFIX) && (hasCapabilities(parsed.header) || hasTier(parsed.header)));

// #1131: cheap and strong read the agent's cell; default, no tier and a null cell name no model, so the subagent runs on the session's
const tierModel = (cells: TierCells, tier: Tier | undefined): string | undefined =>
  (tier === 'cheap' || tier === 'strong' ? cells[tier] ?? undefined : undefined);

// #1131: a skill stage starts as a slash command, where a model would override the stage's: its tier refuses the file at the key's line, as the
// lint marks it red. A bad value is the parse's own error at that line
function tierRefusal(path: string, parsed: ParsedTemplate): RenderResult | undefined {
  if (!path.startsWith(SKILLS_PREFIX) || !hasTier(parsed.header)) return undefined;
  if (parsed.tier === undefined || parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  return { ok: false, errors: [{ line: parsed.tier.line, message: TIER_ONLY_FOR_SUBAGENTS }] };
}

// A .liquid file through Liquid, a .md that needs delivery through its header, any other .md as it is; `model` is Claude's for the file's tier
function deliver(path: string, raw: string, parsed: ParsedTemplate, workspace: RenderWorkspace, model: string | undefined): RenderResult {
  if (path.endsWith(LIQUID_SUFFIX)) return renderTemplate(parsed, workspace, model);
  return needsDelivery(path, parsed) ? stripHeader(parsed, model) : { ok: true, text: raw };
}

// Every .liquid file, and every .md whose header has declarations (#338, decision 10: its basedOn must not reach Claude Code) or is an agent's
// with can: (#665) or tier: (#1131), rendered for
// `target` with its values (#621) under its delivered name; any other .md is copied untouched but for ${HIVE_PLUGIN_ROOT}, which every delivered
// .md gets as `dir` (#446), so Claude and Codex's copy alike read a real path. Answers the items whose template failed, each error logged once,
// and each delivered agent's tier by file name, for Codex's and Copilot's models (#1131). The template module's messages hold no path, and the
// path logged is relative to the folder
async function renderTemplates(tmp: string, dir: string, target: RenderWorkspace, claude: TierCells, log: Pick<Logger, 'error'>): Promise<{ failed: Set<string>; tiers: Map<string, Tier> }> {
  const failed = new Set<string>();
  const tiers = new Map<string, Tier>();
  for (const path of (await listFiles(tmp)).filter((p) => p.endsWith(LIQUID_SUFFIX) || p.endsWith(MD_SUFFIX))) {
    const raw = await readFile(join(tmp, path), 'utf8');
    const parsed = parseTemplate(raw);
    const refused = tierRefusal(path, parsed);
    if (refused === undefined && !path.endsWith(LIQUID_SUFFIX) && !needsDelivery(path, parsed) && !raw.includes(PLUGIN_ROOT)) continue; // left byte for byte
    const result = refused ?? deliver(path, raw, parsed, target, tierModel(claude, parsed.tier?.value));
    if (!result.ok) {
      for (const error of result.errors) log.error(`plugin render ${target.name}: ${path}:${error.line} ${error.message}`);
      failed.add(itemPath(path));
      continue;
    }
    const delivered = deliveredName(path);
    await rm(join(tmp, delivered), GONE); // a symlink left there by hand is replaced, never written through
    await writeFile(join(tmp, delivered), rooted(result.text, dir));
    if (delivered !== path) await rm(join(tmp, path)); // a .md is delivered under its own name: removing the source would remove the delivery
    if (parsed.tier !== undefined && delivered.startsWith(AGENTS_PREFIX)) tiers.set(delivered.slice(AGENTS_PREFIX.length), parsed.tier.value);
  }
  return { failed, tiers };
}

// #1131: file name -> the model a tier names for one agent; a tier that names none is no entry, so that agent's file gets no model line
const modelsFor = (tiers: ReadonlyMap<string, Tier>, cells: TierCells): Map<string, string> =>
  new Map([...tiers].flatMap(([file, tier]): [string, string][] => {
    const model = tierModel(cells, tier);
    return model === undefined ? [] : [[file, model]];
  }));

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

// The current folder aside, the new one in, the old one gone. Launches wait on ready(), so none reads in between; a failed second rename puts
// the current folder back
async function swap(dir: string, tmp: string, old: string): Promise<void> {
  await rename(dir, old).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; // a first write has no folder to set aside
  });
  try {
    await rename(tmp, dir);
  } catch (err) {
    await rename(old, dir).catch(() => undefined);
    throw err;
  }
  await rm(old, GONE).catch(() => undefined); // the new folder is in: a leftover .old-* goes with the next write
}

// What a write needs besides its config; `present` is the set of workspaces with a folder, shared with dir()
interface Ctx {
  home: string;
  root: string;
  pluginSource: string;
  log: Pick<Logger, 'error'>;
  env: () => NodeJS.ProcessEnv;
  present: Set<string>;
}

// One workspace, built in .tmp-<name> and swapped in. A failing template keeps the previous folder whole; with none, the folder goes without
// that item. Any I/O error removes the temporary folder and logs its class
async function writeOne(ctx: Ctx, items: readonly CatalogueItem[], target: RenderWorkspace, agentTiers: RenderConfig['agentTiers']): Promise<void> {
  const workspace = target.name;
  const { home, root, log, present } = ctx;
  let tmp: string | undefined;
  try {
    const dir = pluginRenderPath(home, workspace);
    const name = encodeURIComponent(workspace);
    tmp = join(root, `${TMP_PREFIX}${name}`);
    const old = join(root, `${OLD_PREFIX}${name}`);
    await Promise.all([rm(tmp, GONE), rm(old, GONE)]); // what a crash left
    await cp(ctx.pluginSource, tmp, { recursive: true });
    await rm(join(tmp, HIVE_VARIABLES_FILE), GONE); // #1262: the Hive's definitions are the Hive's to read, not a run's
    await overlay(home, tmp, items, workspace);
    const { failed, tiers } = await renderTemplates(tmp, dir, target, agentTiers.claude, log);
    if (failed.size > 0 && present.has(workspace)) {
      await rm(tmp, GONE);
      // #1131: the kept folder keeps the copy it had, and its models: this write delivered no folder to map tiers from. A copy an earlier Hive
      // never wrote must not stay missing (#1130), so only then is one made, with no model
      if (!(await exists(copilotPluginDir(dir)))) await copilotCopy(ctx, workspace, dir, new Map());
      return;
    }
    for (const path of failed) await rm(join(tmp, path), GONE);
    await swap(dir, tmp, old);
    present.add(workspace);
    await copilotCopy(ctx, workspace, dir, modelsFor(tiers, agentTiers.copilot)); // before Codex's, which may throw: never skipped by it
    await prepareCodexWorkspace(dir, ctx.env(), modelsFor(tiers, agentTiers.codex));
  } catch (err) {
    if (tmp !== undefined) await rm(tmp, GONE).catch(() => undefined);
    log.error(`plugin render ${workspace}: not written (${errorName(err)})`);
  }
}

// #1130: Copilot's copy of the folder in place. Its own failure is its own log line: Claude's folder was written, so "not written" would lie
async function copilotCopy(ctx: Ctx, workspace: string, dir: string, models: ReadonlyMap<string, string>): Promise<void> {
  await prepareCopilotWorkspace(dir, models).catch((err: unknown) => ctx.log.error(`plugin render ${workspace}: Copilot copy not written (${errorName(err)})`));
}

// Every folder no workspace of the config owns, an earlier boot's included, with its Codex copy and roles. Dot entries stay: .codex holds the
// kept workspaces' roles, and a .tmp-* or .old-* goes with its own workspace's next write
async function sweep(ctx: Ctx, config: RenderConfig): Promise<void> {
  const kept = new Set(config.comb.workspaces.map((w) => w.name));
  for (const entry of await readdir(ctx.root)) {
    if (entry.startsWith('.')) continue;
    const workspace = workspaceOf(entry);
    if (workspace !== undefined && kept.has(workspace)) continue;
    if (workspace !== undefined) ctx.present.delete(workspace); // before the folder goes: a launch in between must not name it
    const dir = join(ctx.root, entry);
    await removeCodexWorkspace(dir, ctx.env()); // first: once the folder is gone, nothing names its Codex copy
    await removeCopilotWorkspace(dir);
    await rm(dir, GONE);
  }
}

async function writeAll(ctx: Ctx, config: RenderConfig, only?: readonly string[]): Promise<void> {
  await mkdir(ctx.root, { recursive: true, mode: DIR_MODE });
  const items = await readCatalogue({ home: ctx.home, pluginSource: ctx.pluginSource, workspaces: config.comb.workspaces });
  const hive = readHiveVariables(ctx.pluginSource, ctx.log); // from the plugin this render reads: a run home's is its experiment's pinned one
  for (const workspace of config.comb.workspaces) if (only === undefined || only.includes(workspace.name)) await writeOne(ctx, items, renderWorkspaceOf(config, workspace, hive), config.agentTiers);
  if (only === undefined) await sweep(ctx, config);
}

/** The workspaces' plugin folders (#316): written on boot, on every Settings save and on every custom store change; read by every agent launch
 * through dir(), once ready() settles. */
export function createPluginRender(deps: PluginRenderDeps): PluginRender {
  const { home, log } = deps;
  const root = join(home, PLUGINS_DIR);
  // env is read per write: a test points CODEX_HOME elsewhere after the server is created
  const ctx: Ctx = { home, root, pluginSource: deps.pluginSource, log, env: () => deps.env ?? process.env, present: existingFolders(root) };
  let chain: Promise<void> = Promise.resolve();
  return {
    // One write at a time, each from its own config: two writes in flight never leave the older render on disk
    write: (config, only) => {
      chain = chain.then(() => writeAll(ctx, config, only)).catch((err: unknown) => log.error(`plugin render: not written (${errorName(err)})`));
      return chain;
    },
    dir: (workspace) => {
      if (!ctx.present.has(workspace)) throw new NoPluginFolderError(workspace);
      return pluginRenderPath(home, workspace);
    },
    ready: () => chain,
  };
}
