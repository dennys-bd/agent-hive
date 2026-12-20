import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { detectAgents } from './agents.js';
import { createDetected, type Detected } from './detected.js';
import { detectTools } from './tools.js';
import { agentDirs } from './agents/command.js';
import { writeConfigFile } from './config-write.js';
import { startingConfig } from './starting-config.js';
import { createExec } from './exec-path.js';
import { createGithubAccount, selectionOf, type GithubAccount, type SelectedGithub } from './github-account.js';
import { createGhToken } from './github-token.js';
import { moveEventsFiles } from './facts.js';
import { createSource, createSources, resolveSources } from './source.js';
import { parseConfig, predatesComb, readConfig, unnamedWorkspacePath, workspaceScope } from './config.js';
import { acquireLock, readDaemonPort, releaseLock, removeDaemonSecret, writeAtomically, writeDaemonPort, writeDaemonSecret } from './daemon-files.js';
import { NEW_TOUR } from './view-state.js';
import { readViewState, VIEW_STATE_FILE } from './view-store.js';
import { pluginSource, PROMPTS_DIR } from './hooks-settings.js';
import { renderSource } from './benchmark/run-home.js';
import { migrateWorkspaceVariables } from './plugin-variables-migrate.js';
import { languageFrom, systemLanguage } from './language.js';
import { checkHome } from './home-acl.js';
import { createLogger, type Logger } from './log.js';
import { posixShell, type PosixShell } from './posix-shell.js';
import { predatesTaskProps } from './task-props.js';
import { accessFor } from './read-model/access.js';
import { openReadModel, READ_MODEL_FILE, type ReadModel, type SyncKind } from './read-model/db.js';
import type { ItemStore } from './read-model/items.js';
import { newSecret } from './secret.js';
import { frozenState, readRunMode } from './benchmark/run-mode.js';
import { createServer, type HiveServer, type ServerDeps, type SourceFactory } from './server.js';
import { loadState } from './state-store.js';
import { hydrate } from './hydrate.js';
import { openUsageStore } from './usage-store.js';
import { bootTelemetry } from './telemetry-boot.js';
import { createDevTools, type DevTools } from './dev-tools.js';
import { createDevToolsStore } from './dev-tools-store.js';
import { BENCHMARK_PR_IN_NEW, LOCAL_MACHINE, MCP_DEFAULTS, APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, CLEAN_EXPERIMENT_DEFAULTS, CLOSE_TAB_DEFAULTS, CONSOLE_LINES_DEFAULT, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIDEBARS_PER_VIEW_DEFAULTS, SIGNALS_DEFAULTS, SLEEP_NOTICE_DEFAULTS, VIEWER_DEFAULTS, type Source, type SourceItem, type Config, type Exec, type Language } from './types.js';
import { flatten } from './flows.js';

// #633: the boot's detectAgents finds Claude in ~\.local\bin and Codex's .cmd on win32
const execFileAsync: Exec = createExec({ platform: process.platform, env: process.env, dirsFor: (name) => agentDirs(name, process.platform, process.env) });

export interface BootedHive {
  port: number;
  server: HiveServer;
}

/** What run.ts injects into the server (`onStop` ends the daemon, `spawnPty` is node-pty, #251); `launchPty` and `sourceFactory` only the
 * tests (a fake that opens nothing, a machine that is not this one, a source that needs no gh). */
export interface BootOptions extends Pick<ServerDeps, 'readPlanLimits' | 'launchPty' | 'spawnPty' | 'onStop' | 'detected' | 'sourceFactory'> {
  posixShell?: () => PosixShell; // tests only: a resolver that throws, as on Windows without Git for Windows (#631)
  locale?: string; // Electron's app.getLocale(); absent (run.js) → the Node process locale
}

/** What both modes' createServer get: the options plus this boot's secret (#467). */
type BootDeps = Omit<BootOptions, 'locale' | 'posixShell'> & Pick<ServerDeps, 'secret' | 'usage' | 'telemetry'> & { githubAccount: GithubAccount };

export async function bootHive(home: string, options: BootOptions = {}): Promise<BootedHive> {
  const { posixShell: resolveShell = posixShell, ...rest } = options;
  const log = createLogger(home); // before anything else: it creates the home, and a config that fails to parse and setup mode log too
  // #631: the shell every pty, RUN and formatter line runs through, resolved and kept before the lock: a Windows machine without Git for
  // Windows ends the boot with the resolver's one line (run.ts logs err.message) and leaves the home free
  resolveShell();
  // #628: a home others can read is refused before it is locked (win32 only; a no-op elsewhere)
  checkHome(home);
  // One daemon per home (#466), under an OS lock a helper holds for the daemon's lifetime (#479): before the prompts sweep and the bind.
  // run.ts releases it on a clean stop; any exit releases it too
  await acquireLock(home, (status) => log.error(`lock: the hive.lock helper exited (${status}); this home no longer keeps a second daemon out`));
  try {
    // A new secret per boot (#467): the daemon never answers without one, and every older copy stops opening it. On disk only after the
    // bind (listenAndRecord), or a client would send it to the old port hive.port still names, which another account may hold by then
    return await bootLocked(home, rest, log, newSecret());
  } catch (err) {
    removeDaemonSecret(home); // before releaseLock: once the lock is free, the next daemon writes its own secret
    releaseLock(home); // a failed boot frees the home for the next start at once (#479)
    throw err;
  }
}

async function bootLocked(home: string, options: Omit<BootOptions, 'posixShell'>, log: Logger, secret: string): Promise<BootedHive> {
  const { locale, ...given } = options;
  const language = locale === undefined ? systemLanguage() : languageFrom(locale);
  // Only a launch reads a prompt file ($(cat …) in the worker command) and every spawn rewrites it: a previous run's files are dead
  // weight (#107). Here, not in prepareHome: activate calls that on every settings save, with a spawn possibly in flight.
  await rm(join(home, PROMPTS_DIR), { recursive: true, force: true });
  const raw = await readConfig(home).catch((err: Error) => {
    log.error(`config: ${err.message}`);
    throw err;
  });
  // #657: an empty home gets the starting config on disk, then boots as any configured home; hive.lock keeps a second boot off the write
  const present = raw === undefined ? await writeStartingConfig(home, log) : raw; // only a missing file: a file holding `null` is a broken file, for setup mode
  // #621, decision 7: a workspace from before `variables` gets its values out of the custom store's templates, written to the file before the
  // parse reads it; the plugin is the one this home's daemon renders from (#459)
  const migrated = await migrateWorkspaceVariables(present, { home, pluginSource: renderSource(home, pluginSource()), log });
  // a config that cannot parse is refused before a store opens: win32 cannot remove an open usage.sqlite from the home (#655)
  const parsed = parseOrFallback(migrated, log);
  // Which agent CLIs and tools this machine has (#516, #657): detected here, again on the tour's check again, read by everything at the time
  // of use. A test hands its own holder
  const detected = given.detected ?? (await detectOnBoot());
  // #271: one store for both modes, since a setup saved in place runs workers too. It never rejects: one that cannot open keeps nothing and says
  // so in hive.log.
  // #93: the fact log was events.jsonl. Its generations move first, so the usage store's first import below reads them and the server's
  // writer appends to the moved file; under hive.lock, so no other daemon writes them meanwhile
  moveEventsFiles(home, log);
  const usage = await openUsageStore(home, log);
  const telemetry = await bootTelemetry(home, log); // #761: in setup mode too; it never rejects
  const deps: BootDeps = { ...given, detected, secret, usage, telemetry, githubAccount: createGithubAccount({ machine: createGhToken() }) };
  // #190: the model opens before the boot adapters, so each one stores its items there, a reused one included. #401: setup mode gets it too,
  // since the server wires it once: the first Settings save leaves setup mode in place, and its adapters and the read routes need it
  const readModel = await openModel(home, log);
  try {
    return await bootMode(home, log, language, deps, parsed, readModel);
  } catch (err) {
    // the boot fails (a failed bind): nothing else would close the handles just opened. win32 keeps an open usage.sqlite* busy, and the
    // home cannot be removed (#655), so the usage store closes even when the model's close throws
    try {
      readModel?.close();
    } finally {
      usage.close();
      telemetry.close();
    }
    throw err;
  }
}

// The boot's detection (#657): the daemon's own exec for both, so the agents and the tools resolve as a worker's pty would
async function detectOnBoot(): Promise<Detected> {
  const detected = createDetected(async () => {
    const [agents, tools] = await Promise.all([detectAgents({ exec: execFileAsync }), detectTools(execFileAsync)]);
    return { agents, tools };
  });
  await detected.recheck();
  return detected;
}

// #657: what an empty home boots on. A failed write ends the boot with its message, as any other boot failure does
async function writeStartingConfig(home: string, log: Logger): Promise<Config> {
  const config = startingConfig();
  await writeConfigFile(home, config).catch((err: Error) => {
    log.error(`config: the starting config was not written: ${err.message}`);
    throw err;
  });
  startTour(home, log);
  log.info(`boot home=${home} mode=starting-config`);
  return config;
}

// #657: only the boot that wrote the starting config starts the tour; a home with a file of its own never gets the key, which the UI reads
// as done (tourProgressOf). Keys already in the file stay. A layout never fails a boot (#484), so a failed write only warns: that home sees no tour
function startTour(home: string, log: Logger): void {
  try {
    writeAtomically(join(home, VIEW_STATE_FILE), `${JSON.stringify({ ...readViewState(home), tour: NEW_TOUR })}\n`);
  } catch (err) {
    log.warn(`view-state: the tour was not started: ${(err as Error).message}`);
  }
}

// #937: the Developer Tools permission of this daemon's responsible app, its history kept in the home
const devToolsOf = (home: string, log: Logger, isRun: boolean): DevTools =>
  createDevTools({ exec: execFileAsync, platform: process.platform, isRun, store: createDevToolsStore(home, log), log });

// #282, #567: a boot adapter's write answer and its refetch reach the server, which exists only after the boot adapters
type Relay = Pick<ItemStore, 'notify' | 'refetch'>;

async function bootMode(home: string, log: Logger, language: Language, deps: BootDeps, parsed: ParsedConfig, readModel: ReadModel | undefined): Promise<BootedHive> {
  if ('fallback' in parsed) return bootSetupMode(home, log, language, deps, readModel, parsed.fallback, parsed.proposed);
  const { config } = parsed;
  log.setLevel(config.logLevel);
  deps.githubAccount.use(selectionOf(config)); // #959: before the boot adapters resolve, so they read as the selected login
  // #282: a boot adapter's write answer names its issue row's repository to the open views, through the server once it exists
  const relay: Relay = { notify: () => undefined, refetch: async () => 'skipped' };
  const items = readModel && bootItemStore(readModel, config, log, deps.githubAccount.selected, relay);
  // A test injects a source that needs no gh (#740); the daemon builds the real adapters
  const build: SourceFactory = deps.sourceFactory ?? ((spec, store) => createSource(spec, { log, ghToken: deps.githubAccount.selected, ...(store === undefined ? {} : { items: store }) }));
  const sources = createSources(config, (spec) => build(spec, items));
  let resolved: Map<string, Source>;
  try {
    // #291: a source the network kept out is no broken config: hive mode with it unresolved, the tasks from the read model, a later poll resolves it
    resolved = await resolveSources(sources, { deferOffline: true, log });
  } catch (err) {
    // A saved config whose source is gone (a GitHub Project deleted, access revoked) must not kill the app: reopen the settings form with the reason, which names the source (#180).
    const error = (err as Error).message;
    log.error(`source: ${error}`);
    return bootSetupMode(home, log, language, deps, readModel, { config, error });
  }
  return bootHiveMode(home, log, language, deps, config, resolved, readModel, relay);
}

// The daemon's read model (#180): opened by bootLocked before the boot adapters (#190), under the hive.lock bootHive already holds, in either
// mode (#401); the server closes it. openReadModel imports node:sqlite itself, so its warning stays in the process that opens it. A file
// it cannot open is no reason to stop the Hive: logged, and no read sync runs.
async function openModel(home: string, log: Logger): Promise<ReadModel | undefined> {
  try {
    const { db, resync } = await openReadModel(join(home, READ_MODEL_FILE));
    if (resync) log.info('read model: the file could not be read and was rebuilt empty; a full sync follows');
    return db;
  } catch (err) {
    log.error(`read model: not opened, so nothing syncs: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

// The boot adapters' store (#190): rows under the login auth.github reads with, as the server's own store has them. A Settings save that
// changes auth builds new adapters through the server's factory. notify: the server's readModel event, relayed (#282); refetch: the read
// loop's, relayed the same way (#567)
// ponytail: one accessFor per poll: in cli mode a stat of gh's hosts.yml, no process (#503)
function bootItemStore(db: ReadModel, config: Config, log: Logger, ghToken: SelectedGithub, relay: Relay): ItemStore {
  return {
    db, source: async () => (await accessFor(config.auth?.github ?? 'cli', { ghToken, log }))?.source,
    notify: (repository, kinds) => relay.notify(repository, kinds), refetch: (repository, number) => relay.refetch(repository, number),
  };
}

// #191: what every source's read model holds, read with no network call before the first rule runs, so the lean tasks state.json loaded
// get their source fields back. A source whose read fails is logged and skipped: its tasks stay lean until its first poll
async function storedItems(sources: ReadonlyMap<string, Source>, log: Logger): Promise<SourceItem[]> {
  const read = await Promise.all([...sources].map(async ([name, source]): Promise<SourceItem[]> => {
    try {
      return (await source.stored?.()) ?? [];
    } catch (err) {
      log.error(`source ${name}: the read model's listing was not read at boot: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }));
  return read.flat();
}

async function bootHiveMode(
  home: string, log: Logger, language: Language, deps: BootDeps, config: Config, sources: Map<string, Source>, readModel: ReadModel | undefined, relay: Relay,
): Promise<BootedHive> {
  const names = config.comb.workspaces.map((p) => p.name).join(',');
  log.info(`boot home=${home} workspaces=${names} mode=hive`);
  const runMode = await readRunMode(home, log); // #475: a benchmark run's home; a broken marker fails the boot
  // state.json carries a copy of the budget; the config file is the source, so a hand edit wins on boot. #191: its lean tasks get their
  // source fields back from the read model before createServer, so no rule runs on a task without them when the model has them
  const loaded = await loadState(home, workspaceScope(config));
  const saved = { ...loaded, tasks: hydrate(loaded.tasks, await storedItems(sources, log)), budget: config.budget, usageRules: config.usageRules, flows: config.comb.flows, ...flatten(config.comb.flows), signals: config.signals };
  // listen() builds the runtime on the bound port, hooks.json and the workspaces' git excludes included (#466)
  const state = runMode?.marker.frozen === true ? frozenState(saved) : saved; // #475: an ended run's Hive starts nothing
  const server = createServer({ home, runtime: { config, sources }, state, log, systemLanguage: language, devTools: devToolsOf(home, log, runMode !== undefined), ...deps, ...(readModel === undefined ? {} : { readModel }), ...(runMode === undefined ? {} : { runMode }) });
  relay.notify = (repository: string, kinds: SyncKind[]): void => server.notifyReadModel(repository, kinds);
  relay.refetch = (repository: string, number: number) => server.refetchIssue(repository, number);
  const port = await listenAndRecord(server, home, deps.secret);
  await server.boot(saved); // strays and the boot reducer: the same order as the first POST /settings
  await server.poll();
  await server.refreshPlanLimits(); // hive mode skips configure(): the same order, source first, then the account
  console.log(`Agent Hive em http://127.0.0.1:${port} (home: ${home}, workspaces: ${names.split(',').join(', ')}, pid ${process.pid})`);
  return { port, server };
}

// The last port first, so the window and the viewer's cookie keep their origin (the view state no longer depends on it, #484); then
// hive.port names the one bound, for every client and the next boot (#466). Written after the bind: a client never reads a port nothing
// listens on yet. hive.secret after it (#467): a client that reads the new secret reads the port that holds it; one that reads the new
// port with the old secret only fails that request.
async function listenAndRecord(server: HiveServer, home: string, secret: string): Promise<number> {
  const port = await server.listen(readDaemonPort(home));
  writeDaemonPort(home, port);
  writeDaemonSecret(home, secret);
  return port;
}

// A file from before the Comb, or with a source setting from before #293, must not kill the app: the settings form opens empty with the reason
// (no proposal, #132). One from before #198 lacks only the viewer settings: the form opens prefilled with the rest. Any other parse failure is fatal.
type ParsedConfig = { config: Config } | { fallback: NonNullable<ServerDeps['setupFallback']>; proposed?: string };
function parseOrFallback(raw: unknown, log: Logger): ParsedConfig {
  try {
    return { config: parseConfig(raw) };
  } catch (err) {
    const error = (err as Error).message;
    log.error(`config: ${error}`);
    const prefill = prefillWithoutSettings(raw);
    if (prefill) return { fallback: { config: prefill, error } };
    const proposed = unnamedWorkspacePath(raw); // workspaces saved before they had names (#179): the form reopens with that folder
    if (!predatesComb(raw) && !predatesTaskProps(raw) && proposed === undefined) throw err;
    return { fallback: { error }, ...(proposed === undefined ? {} : { proposed }) };
  }
}

// The file as the form would save it once the settings from #513, #236, #258, #233, #268, #296, #300, #348, #376, #404, #1044, #353, #449, #496, #614, #573, #805, #821, #727, #796, #199, #1110 and #1165 are filled in: only the form
// sees it; nothing is written until a save. A key that is there but wrong still fails here, and so does any other problem.
function prefillWithoutSettings(raw: unknown): Config | undefined {
  try {
    return parseConfig({ ...VIEWER_DEFAULTS, ...CLOSE_TAB_DEFAULTS, ...SLEEP_NOTICE_DEFAULTS, deleteActivity: DELETE_ACTIVITY_DEFAULTS, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, theme: 'system', terminalFont: '', trustedDomains: [], gitlabHosts: [], variables: {}, consoleLines: CONSOLE_LINES_DEFAULT, shortcuts: {}, sidebarsPerView: SIDEBARS_PER_VIEW_DEFAULTS, signals: SIGNALS_DEFAULTS, mcp: MCP_DEFAULTS, commandSemaphores: [], ...(withCommands(raw) as Record<string, unknown>) });
  } catch {
    return undefined;
  }
}

// A file from before #348, or a Comb from before #511 with no command at all (the migration fills comb.commands from workspace commands): a
// workspace without env gets an empty one and the Comb no command, as a setting from before its key gets its default. A key that is there,
// even a wrong one, wins the spread, so the parse still fails on it.
function withCommands(raw: unknown): unknown {
  const comb = typeof raw === 'object' && raw !== null ? (raw as { comb?: unknown }).comb : undefined;
  const workspaces = typeof comb === 'object' && comb !== null ? (comb as { workspaces?: unknown }).workspaces : undefined;
  if (!Array.isArray(workspaces)) return raw;
  const filled = workspaces.map((p: unknown) => (typeof p === 'object' && p !== null ? { env: {}, fork: null, nestedRepos: [], notNestedRepos: [], benchmarkPrIn: BENCHMARK_PR_IN_NEW, machine: LOCAL_MACHINE, ...p } : p)); // #854: a file from before fork, undecided; #653: before nested repos, none; #477: before benchmark PRs, a temporary worktree; #931: before machines, the local one
  return { ...(raw as object), comb: { commands: [], ...(comb as object), workspaces: filled } };
}

// A file that cannot boot (one parseOrFallback sends to the form, or a saved source that cannot be read): serve only the settings form with
// the reason; POST /settings finishes the boot in place. #657: an empty home never lands here, it boots on the starting config, so nothing is
// proposed from the folder the Hive started in; only a file from before #179 proposes its unnamed workspace's folder.
async function bootSetupMode(
  home: string, log: Logger, language: Language, deps: BootDeps, readModel: ReadModel | undefined,
  setupFallback: NonNullable<ServerDeps['setupFallback']>, proposed?: string,
): Promise<BootedHive> {
  log.info(`boot home=${home} mode=setup reason=${setupFallback.error}`);
  // The read loop idles until the save sets a config: a round with no repositories reads no login and sends no request
  const server = createServer({ home, setupFallback, proposedWorkspace: proposed, log, systemLanguage: language, devTools: devToolsOf(home, log, false), ...deps, ...(readModel === undefined ? {} : { readModel }) });
  const bound = await listenAndRecord(server, home, deps.secret);
  console.log(`Agent Hive em modo setup em http://127.0.0.1:${bound} (home: ${home}, pid ${process.pid}, ${setupFallback.error})`);
  return { port: bound, server };
}
