import { execFile, spawn } from 'node:child_process';
import { access, mkdir, rm } from 'node:fs/promises';
import type { Server as HttpServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import express, { type NextFunction, type Request, type Response } from 'express';
import { type BenchEvaluatorDeps, createBenchEvaluator, benchRunDeps } from './benchmark/evaluate-service.js';
import { drafter, serial } from './benchmark/drafts.js';
import { execRun } from './benchmark/exec.js';
import { registerRunMode, type RunMode, viewerInput } from './benchmark/run-mode.js';
import { startupGuard } from './benchmark/startup-guard.js';
import { experimentFolder } from './benchmark/store.js';
import { renderSource } from './benchmark/run-home.js';
import { type BenchRunnerDeps, createBenchRunner } from './benchmark/runner.js';
import { writeConfigFile } from './config-write.js';
import { createSource, createSources, resolveSources } from './source.js';
import { awaitDeviceLogin, requestDeviceCode, store as storeGithubLogin, type DeviceCode, type GithubLoginDeps } from './sources/github-auth.js';
import { createExec } from './exec-path.js';
import { type Exec as GhExec, gqlFor, selectedGhExec } from './sources/github-gql.js';
import { createGithubAccount, ghEnvOf, ghLoginsOf, ghMachines, selectionOf, switchSelection, withGhEnv, type GhEnv, type GithubAccount } from './github-account.js';
import { createDistroGhToken, createGhToken, type GhToken } from './github-token.js';
import { listFilterOptions, listProjects } from './sources/github.js';
import { branchFor, sessionsOf, taskId, taskLabel, itemSource, renamedId } from './tasks.js';
import { activityOfWorker, recordOf, taskOfActivity, taskOfWorker, isPlainTerminal } from './activities.js';
import { createLeftItems } from './left-items.js';
import { taskWorkspace, parseSource, workspaceByName, workspaceScope, requireWorkspace, loadConfigIfPresent } from './config.js';
import { commandShimDir, installCommandShims, shimWords } from './command-shim.js';
import { createConsoleStore } from './console.js';
import { createCommandRunStore } from './command-runs.js';
import { createEditorMachines } from './editor-machines.js';
import { installRefusal } from './machine-refusals.js';
import { createSchemaCatalog } from './json-schemas.js';
import { createLspHost, type LspHost } from './lsp-host.js';
import { createWorkerLsp, runLspServers, settles } from './worker-lsp.js';
import type { HeadlessSeams } from './headless-run.js';
import { createHeldStops } from './held-stops.js';
import { createMemoryStore, errorName } from './memory.js';
import { createPassageStore, protocolRenderer } from './passage-store.js';
import { registerMemoryRoutes, runMemory, writeMemoryProtocols } from './server-memory.js';
import { registerProtocolRoutes } from './server-protocol.js';
import { pluginVersion } from './item-sources.js';
import { excludeFromGit, pluginSource, type ProtocolPaths } from './hooks-settings.js';
import { prepareHome } from './home-hooks.js';
import { createDetected, type Detected, type DetectedLists } from './detected.js';
import { AGENTS, ALL_AGENTS, knownAgent, planLimitAgents, ranAgent } from './agents.js';
import { agentMachine, type Wanted } from './agent-machine.js';
import { agentCommand, agentDirs } from './agents/command.js';
import { runners } from './agents/registry.js';
import { createStartReads } from './start-reads.js';
import { createLogger, describeChanges, describeStages, describeEffect, describeEvent, type Logger } from './log.js';
import { createFactLog, type FactLog, type FactRecord } from './facts.js';
import { createServerFacts, HOOKS_PREFIX, UI_HEADER, WRITE_METHODS } from './server-facts.js';
import { canCloseTask, mountMcp } from './mcp.js';
import { createDeliver, createDeliverLocal, type Deliver } from './review-deliver.js';
import { createLocalReviewStore, createReviewStore, droppedReviews } from './review-store.js';
import { createPrReviewStore, droppedPrReviews } from './pr-review-store.js';
import { createProposalStore, keptNames } from './proposal-store.js';
import { createPtyHost, NO_PTY, type SpawnPty } from './pty-host.js';
import { bracketedPaste } from './pty-paste.js';
import { createBackoffTimers } from './backoff-timers.js';
import { createKeepAwake, type KeepAwakeSpawn, spawnKeepAwake } from './keep-awake.js';
import { keptOutFor } from './kept-out.js';
import { syncsFor, treesFor, effectiveLimits, isChildSession, reduce, SIGNALS } from './orchestrator.js';
import { nextPicks, picksSent } from './next-picks.js';
import { shutdownCommand } from './platform-commands.js';
import { POLL_INTERVAL_MS, shouldPoll } from './polling.js';
import { type FindShell, findPosixShell } from './posix-shell.js';
import { shimInstall } from './shim.js';
import { prNumber } from './pull-requests.js';
import type { GitlabReadAccess } from './gitlab/pr-states.js';
import { pollPrStates } from './server-pr-states.js';
import { formatRateLimits, PLAN_LIMITS_INTERVAL_MS } from './rate-limits.js';
import { readUnlisted, unlistedStarted } from './poll-reads.js';
import { appVersion, liveNames, machineNames, osFacts, osLabel, registerReportRoutes } from './server-report.js';
import { type Refusal, registerTaskRoutes } from './server-tasks.js';
import { registerTimelineRoute } from './server-timeline.js';
import { deleteActivityOnDisk } from './activity-delete.js';
import { stagePrompt } from './run-prompt.js';
import { createRunSpawner } from './server-spawn.js';
import { exitEvent } from './server-exit.js';
import { readCredentials, saveClaudeCredential, writeCredentials } from './credentials.js';
import { gitlabAccess } from './gitlab/account.js';
import type { GitlabAccess } from './gitlab/merge-requests.js';
import { cachedProbe, PROBE_TIMEOUT_MS, type Probe, probeServer } from './mcp-probe.js';
import { registerMcpRoutes } from './server-mcp.js';
import { serversFor } from './mcp-settings.js';
import type { RunMcpServer } from './agents/runner.js';
import { createApprovalMerger, mergeHosts } from './approval-merge.js';
import { clientOf, createGithubOn, type GithubFor, machineOfPr } from './github-on.js';
import { createCiReader } from './server-ci.js';
import { createEvaluateRunner } from './server-evaluate.js';
import { createStageCommandRunner } from './server-stage-commands.js';
import { registerApprovalRoutes } from './server-approval.js';
import { registerDecompositionRoutes } from './server-decomposition.js';
import { docsStayLocal } from './docs-delivery.js';
import { registerReviewThreadRoutes } from './server-review-threads.js';
import { registerLocalReviewRoutes } from './server-review-local.js';
import { registerProjectRoutes } from './server-project.js';
import { blockingTypesOf, canRelateItem, registerBlockerRoutes, relateItem } from './server-blockers.js';
import { renderWorkspaceOf, warnGitlabForks } from './fork.js';
import { registerForkRoutes } from './server-fork.js';
import { registerCopilotTrustRoute } from './server-copilot-trust.js';
import { registerNestedRoute } from './server-nested.js';
import { createWingetJobs, findWinget, isFound } from './machine-local-winget.js';
import { registerInstallRoutes, type WingetHost } from './server-installs.js';
import { createDistroInstalls } from './server-installs-distro.js';
import { distroRefusal, type MachineRouteDeps, nodeTeller, registerMachineRoutes } from './server-machines.js';
import { registerNewWorkspaceRoutes } from './server-new-workspace.js';
import { registerRepoRoutes } from './server-repos.js';
import { accessFor, gitlabSourceOf, type ReadAccess } from './read-model/access.js';
import type { ReadModel, SyncKind } from './read-model/db.js';
import type { ItemStore } from './read-model/items.js';
import type { UsageStore } from './usage-store.js';
import { isRateLimited, type ReportRetry } from './source-errors.js';
import { applyRetrying, sourceActionContext, sourceActionMessage, type SourceActionTarget } from './source-action-retry.js';
import { clickupRoundSources } from './read-model/clickup-round.js';
import { jiraRoundSources } from './read-model/jira-round.js';
import { createReadModelLoop, readModelEvent, type ReadModelLoop, type RefetchOutcome } from './read-model/loop.js';
import { githubRefs, gitlabOriginHost, listRepositories, type RepoRef } from './repos/repositories.js';
import { GITHUB_HOST } from './repo-host.js';
import { type MergeHostDeps, registerPrRoutes } from './server-pr.js';
import { preloaderOf } from './server-pr-changes.js';
import { registerPrGithubRoutes } from './server-pr-github.js';
import { recordCheckpoint } from './server-checkpoints.js';
import { registerRunRoutes, removeTaskTranscript } from './server-runs.js';
import { registerTerminalRoutes, terminalMachine } from './server-terminals.js';
import { shellCwd } from './shell-procs.js';
import { removeTerminalFiles, restoreScrollbacks } from './terminal-files.js';
import { allowedHosts, attachPtySocket, type PtySocket } from './server-pty-socket.js';
import { SECRET_FILE } from './daemon-files.js';
import { matchesSecret, pagePolicy, presentedSecret } from './secret.js';
import { registerConsoleRoutes } from './server-console.js';
import { createDesignFrameTokens, registerDesignFrameMint, registerDesignFrameRoute } from './server-design-frame.js';
import { DRAWIO_ROOT, registerDrawioRoute } from './server-drawio.js';
import { registerEditorInstallRoutes } from './server-editor-install.js';
import { codexModelsCache } from './codex-models.js';
import { registerLaunchOptionsRoute } from './launch-options.js';
import { NO_OPEN_WORK, stoppedByQuit } from './open-work.js';
import { registerOpenRoute, registerResolveRoute } from './server-open.js';
import { EDITOR_FILE_ROUTE, editorBodyTooLarge } from './server-editor.js';
import { registerRuleRoutes } from './server-rules.js';
import { createClaudeAdd, setupTokenEnv } from './claude-account.js';
import { accountPlaces } from './account-places.js';
import { registerClaudeAccountRoutes } from './server-claude-accounts.js';
import { type ClickupRouteDeps, registerClickupRoutes } from './server-clickup.js';
import { clickupColumns, clickupFilterOptions, registerClickupSettingsRoutes } from './server-clickup-settings.js';
import { registerGitlabAccountRoutes } from './server-gitlab-accounts.js';
import { type JiraRouteDeps, registerJiraRoutes } from './server-jira.js';
import { jiraColumns, jiraFilterOptions, registerJiraSettingsRoutes } from './server-jira-settings.js';
import { registerTrustedDomainRoutes } from './server-trusted-domains.js';
import { createCustomStore } from './custom-store.js';
import { createPluginRender } from './plugin-render.js';
import { registerAssistRoutes } from './server-assist.js';
import { registerTemplateReviewRoutes } from './server-template-review.js';
import { NO_BUILT_INS, type RenderWorkspace } from './template.js';
import { registerBenchmarkRoutes } from './server-benchmark.js';
import { registerPluginRoutes } from './server-plugins.js';
import { documentCopier } from './document-copy.js';
import { registerDocumentRoutes } from './server-documents.js';
import { registerProposalAskRoute } from './server-proposal-ask.js';
import { registerProposalRoutes } from './server-proposal.js';
import { readHiveVariables } from './hive-variables.js';
import { registerVariableRoutes } from './server-variables.js';
import { registerViewStateRoutes } from './server-view-state.js';
import type { DevTools } from './dev-tools.js';
import { registerDevToolsRoutes } from './server-dev-tools.js';
import { registerTelemetryRoutes } from './server-telemetry.js';
import { healthOptions } from './health/options.js';
import { NO_OWNERS, ptyOwners } from './health/pty-owners.js';
import { createPtyRecords } from './health/pty-records.js';
import { createPtyRecorder } from './server-pty-records.js';
import { createSampler, type StartHealthWorker } from './health/sampler.js';
import { registerHealthRoute } from './server-health.js';
import { registerHealthProcessesRoute } from './server-health-processes.js';
import { createWorktreesSize, type StartSizeWorker } from './health/worktrees-size.js';
import { registerHealthWorktreesRoute } from './server-health-worktrees.js';
import { registerUiErrorRoutes } from './server-ui-errors.js';
import { NO_TELEMETRY, type Telemetry } from './telemetry.js';
import { registerHoldingsRoute } from './server-holdings.js';
import { registerWorktreeRoutes } from './server-worktrees.js';
import { createTreeWatch, type TreeWatch } from './tree-watch.js';
import { registerGithubAccountRoutes } from './server-github-accounts.js';
import { createGithubAdd, type GithubAdd } from './github-login-gh.js';
import { accountsRefusal } from './accounts-config.js';
import { AccountError, accountEnv, createRunAccounts, refusalLine, reportedAccount, type AccountEnvDeps, type AccountSeam } from './account-env.js';
import { configFrom, forkRefusal, hiveSourceRefusal, movedStages, nestedRefusal, workspacesRefusal, renamesRefusal, setupRefusal, strandedRefusal } from './settings-save.js';
import { placeWorkspaces } from './settings-place.js';
import { createLocalMachine } from './machine-local.js';
import { createMachines } from './machines.js';
import { helperBundle, lspMuxBundle } from './wsl/helper-install.js';
import type { WslDeps } from './wsl/wsl-exe.js';
import { wslHost } from './wsl/wsl-host.js';
import { createIsStopped, type IsStopped, unlessHeld } from './wsl/stopped.js';
import { wslFactory } from './wsl/wsl-machine.js';
import { createHiveNodes, HIVE_NODE } from './wsl/hive-node.js';
import { type MachineFor, type Machines, pathsOf } from './machine.js';
import { killStray, runTmpDir, withoutHiveEnv, writePrompt } from './spawn.js';
import { launchInternalPty } from './spawn-internal.js';
import { createPtyPool, type PtyPool } from './ptys.js';
import { type CommandSemaphores, createSemaphores, isPidAlive } from './command-semaphores.js';
import { activityOfPty, registerSemaphoreRoutes } from './server-semaphores.js';
import type { TerminalSize } from './terminal-wire.js';
import { loadState, saveState } from './state-store.js';
import { dropCopiedTranscript } from './transcript.js';
import { trustedCopies } from './copy-sides.js';
import { isTranscriptIn, isTranscriptPath, isWorkerTranscript, type TranscriptTurn } from './usage.js';
import { createViewStore, readViewState } from './view-store.js';
import {
  CONSOLE_LINES_DEFAULT, GITHUB_AUTHS, isLeaving, LOCAL_MACHINE, MAX_CONCURRENT_MAX, NEW_SOURCE_EPICS, SWITCH_AT_DEFAULT,
  WSL_MACHINE_PREFIX,
  type AuthConfig, type Source, type SourceSpec, type Config, type Effect, type EventsPayload, type Exec, type Experiment, type GithubAuth, type Gql,
  type AgentId, type EditorInstallEvent, type GithubAuthStatus, type HiveEvent, type HookPayload, type Language, type PlanLimitsReader, type LivePty, type SettingsBody, type SettingsInfo, type SettingsResult,
  type Credentials, type Signal, type SourceItem, type Task, type Worker, type LaunchPty, type State, type TreeChange,
  type MachineId, type MachineInstallEvent, type MachinesEvent,
} from './types.js';
import { flatten } from './flows.js';

// #633: every name the server runs resolves per platform; on darwin and linux resolveExec hands it back unchanged
const execFileAsync: Exec = createExec({ platform: process.platform, env: process.env, dirsFor: (name) => agentDirs(name, process.platform, process.env) });
const execFileBuffer = promisify(execFile); // #945: wsl.exe's runner, which reads its output as Buffers (its own messages are UTF-16LE)
const EVERY_AGENT: DetectedLists = { agents: ALL_AGENTS, tools: [] };
const SSE_HEARTBEAT_MS = 25_000;
const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), 'ui');
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409; // not configured, or the state refuses what was asked
const AFTER_SAVE_MESSAGE = 'the config was saved, but the stored value could not be updated';
const HTTP_SERVER_ERROR = 500;
const HTTP_NOT_IMPLEMENTED = 501; // POST /stop with no onStop, POST /plan-limits/refresh with no reader
const HTTP_BAD_GATEWAY = 502;
const NO_PLAN_READING = 'the usage endpoint answered no plan window';
const HTTP_NO_CONTENT = 204; // hook routes: an empty body is "no decision" for Claude Code
const NOT_CONFIGURED_MESSAGE = 'Hive não configurado: salve as configurações primeiro';
const FORBIDDEN_HOST_MESSAGE = 'host não permitido';
const FORBIDDEN_ORIGIN_MESSAGE = 'origem não permitida';
const FORBIDDEN_SECRET_MESSAGE = 'segredo inválido';
const SIGNAL_MESSAGE = `signal must be one of: ${SIGNALS.join(', ')}`;
const ARMED_MESSAGE = 'armed must be true or false';
const ON_MESSAGE = 'on must be a boolean';
const FAILED_STARTS: readonly string[] = ['spawnFailed', 'stageCommandsRefused', 'evaluateBroken'] satisfies HiveEvent['type'][]; // why a run never got to work; dropped once the Hive is closing (#1314)
const TURN_END_EVENTS: readonly string[] = ['Stop', 'StopFailure', 'SessionEnd']; // the only stable points to read a transcript; a failed turn's tokens count too (#805)

export type SourceFactory = (spec: SourceSpec, items?: ItemStore) => Source; // one entry's spec (#180); items: the read model's store, when there is one (#190)

export interface Runtime {
  config: Config;
  sources: Map<string, Source>; // one per comb.sources entry, namespaced (#180)
  hooksPath: string;
  promptsDir: string;
  protocol: ProtocolPaths; // the protocol files (#167): what a stage run and a free session on a task are told of the Hive's tools
  port: number; // the port listen() bound (#466): hooks.json, the MCP URL, the exit trailer and HIVE_PORT all name it
}

export interface ServerDeps {
  treeWatch?: TreeWatch; // #502: the files sidebar's watches; tests inject a recording fake, the default watches each root on its activity's machine (#935)
  accountEnv?: typeof accountEnv; // #953: tests: a seam that refuses where no runner is asked (a terminal); the default is account-env.ts'
  credentialsEnv?: NodeJS.ProcessEnv; // #333: the config home credentials.json is read from; tests inject a temp XDG_CONFIG_HOME, the default is the process's
  preloadPr?: (url: string) => Promise<void>; // #497: hive_pr's preload; tests inject a fake, the default reads the PR's changes
  gitlab?: GitlabReadAccess; // #1052: the PR poll's GitLab clients; tests inject a fake, the default is each host's stored account (gitlabAccess)
  probeMcp?: Probe; // #333: GET /api/mcp's probe; tests inject a fake, the default spawns or calls the server
  home: string; // the Hive's own directory (#202): hive.config.json, state.json, hive.log, hooks.json, prompts/
  /** This boot's secret (#467): what every request and pty upgrade must carry, and what the workers get in their MCP config (their env gets only the path of hive.secret).
   *  bootHive makes it; tests inject one. */
  secret: string;
  /** Hive mode: the saved config and its resolved sources. listen() builds the Runtime from them on the bound port (#466). */
  runtime?: Pick<Runtime, 'config' | 'sources'>;
  state?: State;
  sourceFactory?: SourceFactory;
  launchPty?: LaunchPty; // tests inject a fake; the default opens a real claude
  machines?: Machines; // #158: the machines a task's disk, processes and ptys are on; tests may inject fakes; the default is the local one over exec, launchPty and the pty host
  spawnPty?: SpawnPty; // node-pty from run.ts (#251); tests a fake. Absent: NO_PTY, and an internal worker fails to start
  log?: Logger; // tests inject a fake; default writes <home>/hive.log
  facts?: FactLog; // #742: tests inject a fake; default writes <home>/facts.jsonl beside hive.log
  /** What this machine has (#516, #657): detected on boot, again on POST /tools/check. Absent (tests): every agent available, no tool. */
  detected?: Detected;
  devTools?: DevTools; // #937: macOS's Developer Tools permission, built by bootHive for its home. Absent (tests, an embedded server): not supported
  telemetry?: Telemetry; // #761: opt-in telemetry, built by bootHive for its home; the fact log hands it every record, and close() closes it. Absent (tests, an embedded server): blocked
  healthWorker?: StartHealthWorker; // #975: starts the sampling thread; run.ts injects the real one. Absent (tests, an embedded server): nothing is sampled
  sizeWorker?: StartSizeWorker; // #982: starts the thread that walks one worktrees folder; run.ts injects the real one. Absent (tests, an embedded server): nothing is measured
  headless?: HeadlessSeams; // #877: tests' fake agent CLI for an evaluation's runs
  benchmarkSeams?: { evaluateRun?: BenchEvaluatorDeps['evaluateRun']; io?: BenchRunnerDeps['io'] }; // #1201: tests hold a run's evaluation or an experiment's loop open
  exec?: Exec; // git for the spawn's worktree, the deleteActivity effect and the task routes, gh for the PR states (#207); tests inject a fake and see the calls
  findShell?: FindShell; // #1319: tests inject a Windows without Git for Windows; the default is findPosixShell
  winget?: WingetHost; // #1337: tests inject a Windows with a fake winget; the default looks on this machine
  isStopped?: IsStopped; // #1320: tests inject a stopped distro; the default asks wsl.exe on win32
  keepAwakeSpawn?: KeepAwakeSpawn; // #226: the keep-awake child's spawn; tests inject a fake, the default starts caffeinate / systemd-inhibit
  /** The Hive's own reading of the plan limits; absent (every test) means it never reads. main.ts / run.ts inject the real one. */
  readPlanLimits?: PlanLimitsReader;
  /** What POST /stop schedules once its answer is out: run.ts closes the server and exits. Absent (tests, an embedded server) → 501. */
  onStop?: () => void;
  /** Setup mode with a config that failed to boot: prefills the form (when it parsed) and explains why. */
  setupFallback?: { config?: Config; error: string };
  proposedWorkspace?: string; // setup mode on a file from before #179: its unnamed workspace's folder (#657: never the cwd)
  deliverReview?: Deliver; // a review message's delivery (#591); tests inject a fake, the default pastes into the session's pty
  deliverLocalReview?: Deliver; // a local review message's delivery (#344), keyed by workspace; tests inject a fake, the default pastes into the local session's pty
  systemLanguage?: Language; // from the locale the boot saw; default en. The config's language wins when set
  /** The GitHub Device Flow's edges (fetch, sleep, the config home); tests inject fakes, the default is the real flow. */
  githubLogin?: GithubLoginDeps;
  githubAdd?: GithubAdd; // #960: tests inject a fake, since the real one runs gh. Absent: built from githubLogin's store
  /** The settings listings' GraphQL runner for a transport (#245); tests inject a fake, the default is gqlFor with the server's log. */
  settingsGql?: (auth: GithubAuth) => Gql;
  /** #180: hive mode's read model, opened by bootHive; absent (setup mode, a failed open, every server test) no read sync runs. */
  readModel?: ReadModel;
  /** #271: the usage store bootHive opened; the fact log hands it every record, and close() closes it. Absent (every server test but one): nothing is kept. */
  usage?: UsageStore;
  /** #187: the read sync's login and transports; tests inject a fake, the default is accessFor with auth.github's transport. */
  readAccess?: () => Promise<ReadAccess | undefined>;
  /** #959: the daemon's GitHub account (the selected login and gh's own). Absent (tests, an embedded server): the server builds its own. */
  githubAccount?: GithubAccount;
  /** #959: tests hand a loop that counts kicks; absent, the read model's own when there is one. */
  readLoop?: ReadModelLoop;
  /** #1075: the wait between a source action's attempts; tests inject one that records it, the default is a real timer. */
  sourceActionSleep?: (ms: number) => Promise<void>;
  /** #475: a benchmark run's home (benchmark.json): GET /benchmark-run, the viewer's writes and first terminal input recorded or, frozen, refused. */
  runMode?: RunMode;
  /** #955: the draw.io webapp's folder; tests inject a fixture. Absent: DRAWIO_ROOT, which a skipped fetch leaves missing (every answer a 404). */
  drawioRoot?: string;
}

export interface HiveServer {
  dispatch(event: HiveEvent): Promise<Effect[]>;
  poll(names?: string[], manual?: string[]): Promise<void>; // every named source (all by default), in parallel (#180); manual: items born with auto off (#846)
  reportRetry: ReportRetry; // #812: a dispatch of sourceBackoff, what every caller of a source outside the poll reports a rate limit through
  boot(saved: State): Promise<void>; // strays killed, then the boot reducer
  refreshPlanLimits(replace?: boolean, agents?: readonly AgentId[]): Promise<string | undefined>; // the failure's reason, undefined when read (or nothing to read); agents: only these (#223)
  listen(port: number | undefined): Promise<number>; // tried first; taken, or undefined, the OS picks one (#466)
  close(reason?: string): Promise<void>; // reason: hive.quit's (#742), `close` by default
  getState(): State | undefined;
  notifyReadModel(repository: string, kinds: SyncKind[]): void; // #282: the readModel event, for the boot adapters' write answers
  refetchIssue(repository: string, number: number): Promise<RefetchOutcome>; // #567: the read loop's refetch, for the boot adapters' item store
}

interface Live {
  runtime: Runtime;
  state: State;
}

// What the reducer resolves workspaces and sources against (#179, #180), what deleting an activity forgets (#236, #573), the shutdown window (#233), the
// approval window (#268), the rate-limit wait (#805) and the default agent (#925), from the config and never from state.json: seeded wherever `live` is created, the way the stages are. A
// source's saved status survives while the source is still configured.
const withWorkspaces = (state: State, config: Config): State =>
  ({ ...state, ...workspaceScope(config), deleteActivity: config.deleteActivity, keepDeletedOut: config.keepDeletedOut, shutdownIdleMinutes: config.shutdownIdleMinutes, approvalMinutes: config.approvalMinutes, rateLimitWaitMinutes: config.rateLimitWaitMinutes, defaultAgent: config.defaultAgent, syncs: syncsFor(state.syncs, config.comb.sources.map((b) => b.name)), trees: treesFor(state.trees, config.comb.sources.map((b) => b.name)), ...keptOutFor(state, config.comb.sources.map((b) => b.name)) });

/** Boot-only orphan defense: a run of a previous Hive may still hold a worktree. Every run carries its pty id in claude's argv, a
 * free session too through its --mcp-config path (#283): that uuid is the pkill pattern. A terminal needs none: it lived in the old
 * daemon's pty host and died with it (#378). Every occupied worker is given as dead right after. */
export async function killStrays(state: State, exec: Exec = execFileAsync): Promise<void> {
  const patterns = state.workers.flatMap((s) => (s.runId ? [s.runId] : []));
  await Promise.all(patterns.map((pattern) => killStray(pattern, exec, process.platform)));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

// What a caller that never checked gets: run.ts headless and every test that does not care about the IDEs.

// Query values are strings: `number` is converted, the rest goes to parseConfig as is so it names the bad field. Listing the Status options
// reads neither the task filter, the task properties nor the epics keys: the source gets the empty filter parseSource requires, a placeholder
// default workspace (#293, #688) and a new source's epics keys (#30).
function sourceFromQuery(query: Request['query']): Record<string, unknown> {
  const { type, owner, number } = query;
  return {
    type, owner, number: typeof number === 'string' && number !== '' ? Number(number) : number, filter: [], taskProps: { defaults: { workspace: 'setup', auto: true, entry: null }, rules: [] },
    // only lists the project's options and never reaches parseConfig, so a flow without the default stage cannot refuse it
    ...NEW_SOURCE_EPICS, switchAt: SWITCH_AT_DEFAULT,
  };
}

// The settings form works before anything is saved, so the transport rides on the query; absent (or anything unknown) is cli,
// the one that needs no token — an unauthenticated setup can still list a gh-visible GitHub Project.
function authFromQuery(query: Request['query']): AuthConfig {
  const github = query.auth;
  return { github: GITHUB_AUTHS.includes(github as GithubAuth) ? (github as GithubAuth) : 'cli' };
}

export function createServer(deps: ServerDeps): HiveServer {
  const { home } = deps;
  const log = deps.log ?? createLogger(home);
  // #959: one account for the poll, Settings and the read sync; hive.ts used it before its boot adapters, so this is a no-op on the same config
  const account = deps.githubAccount ?? createGithubAccount({ machine: createGhToken(), env: deps.githubLogin?.env });
  if (deps.runtime) account.use(selectionOf(deps.runtime.config));
  const ghToken = account.selected;
  // A workspace's memory (#797): one file per workspace of the live config; its protocol files follow every change of its rendered text
  const passages = createPassageStore(home); // #336: the user's protocol passages, rendered into every workspace's protocol files
  // #621, #742: a protocol render reads a workspace's values and built-ins from the config activate is writing, which live holds only once
  // activate returns, else from the live one
  // #459: a run home's daemon renders from its experiment's pinned plugin, the main Hive from its own shipped one
  const shippedPlugin = renderSource(home, pluginSource());
  const hiveVariables = readHiveVariables(shippedPlugin, log); // #1262: the Hive's own definitions; the folder does not change while the server runs
  let activating: Config | undefined;
  const renderOf = (name: string): RenderWorkspace => {
    const config = activating ?? live?.runtime.config;
    const workspace = config && workspaceByName(config, name);
    return config && workspace ? renderWorkspaceOf(config, workspace, hiveVariables) : { name, variables: {}, globals: {}, definitions: hiveVariables, builtIns: NO_BUILT_INS };
  };
  const protocolFor = protocolRenderer(passages, log, renderOf);
  const memory = createMemoryStore(home, (name) => live !== undefined && workspaceByName(live.runtime.config, name) !== undefined, log, protocolFor);
  const workerLsp = createWorkerLsp({ home, log }); // #803: one language-server plugin per workspace, for every claude run in it
  const pluginRender = createPluginRender({ home, pluginSource: shippedPlugin, log }); // #316: one plugin folder per workspace, which every agent run of it loads
  const telemetry = deps.telemetry ?? NO_TELEMETRY;
  const ptyRecords = createPtyRecords({ home, log, now: Date.now }); // #981
  // #975: process state like the console's channels; the options are read at each sample, so a Settings save counts at the next one
  const sampler = createSampler({
    records: ptyRecords, // #981
    home, platform: process.platform, startWorker: deps.healthWorker, options: () => healthOptions(live?.runtime.config), log, now: Date.now,
    owners: () => (live === undefined ? NO_OWNERS : ptyOwners(live.state, (activity, ptyId) => machineFor(activity).pty.pid(ptyId))), // #978
    distros: () => [...new Set((live?.runtime.config.comb.workspaces ?? []).map(({ machine }) => machine))].filter((machine) => machine !== LOCAL_MACHINE).map((machine) => machineFor({ machine })), // #979: building one starts nothing
  });
  const keep = (fact: FactRecord): void => {
    deps.usage?.write(fact);
    telemetry.record(fact);
  };
  // run.spawned's server-side fields (#797, #803): the workspace memory and the language servers its launch read
  const memoryFields = runMemory(memory, () => live?.runtime.config);
  const lspFields = runLspServers(workerLsp, () => live?.runtime.config);
  const wiring = createServerFacts(deps.facts ?? createFactLog(home, 'info', { log, keep }), log, Date.now, (state, worker) => ({ ...memoryFields(state, worker), ...lspFields(state, worker) })); // facts.jsonl (#742): activate sets its level with the log's
  const createdAt = Date.now(); // hive.booted's start (#742)
  const systemLanguage = deps.systemLanguage ?? 'en';
  const sourceFactory: SourceFactory = deps.sourceFactory ?? ((spec, items) => createSource(spec, { log, ghToken, ...(items === undefined ? {} : { items }) }));
  // The daemon's ptys (#251) reach every spawn.
  const ptys = createPtyHost(deps.spawnPty ?? NO_PTY, (message) => log.error(message), (message) => log.debug(message)); // #696: a ring that cannot be written; #1216: the grids
  const reviews = createReviewStore(home, (itemId) => live?.state.tasks.some((c) => taskId(c) === itemId) === true); // one file per task (#591)
  const localReviews = createLocalReviewStore(home, (workspace) => live?.state.workspaces.includes(workspace) === true); // one file per workspace's local (#344)
  // One file per PR link (#592), kept for a PR with no task too (#758)
  const prReviews = createPrReviewStore(home);
  // One file per workspace (#1405): what a session proposes for its settings
  const proposals = createProposalStore({ home, isLive: (workspace) => live?.runtime.config.comb.workspaces.some((w) => w.name === workspace) === true, notify: notifyProposal, log });
  // After `live` holds the config: an edit that lands later finds its workspace gone. A file left behind is no reason to fail a save or a boot
  const retainProposals = (config: Config, renames?: unknown): Promise<void> => proposals.retain(keptNames(config.comb.workspaces.map((w) => w.name), renames))
    .catch((err: unknown) => log.error(`proposals: a stored file was not removed (${errorName(err)})`));
  // The console's channels (#353), process state like the ptys: a Settings save reaches the next trim, a boot empties them. Before a config
  // nothing runs, so the default only types the read.
  const consoleStore = createConsoleStore(() => live?.runtime.config.consoleLines ?? CONSOLE_LINES_DEFAULT, notifyConsole);
  const commandRuns = createCommandRunStore(); // #971: beside the console's history, and as short-lived: a restart empties both
  const launch = deps.launchPty ?? launchInternalPty;
  const spawnOptions = { ptys, secretFile: resolve(home, SECRET_FILE), commandShims: commandShimDir(resolve(home)) };
  const ptyPool = createPtyPool();
  // #798: every pty's end frees what it holds on the Command Semaphores, whatever started it: a run, a terminal, a commands stage's command
  // A terminal woken in the same id (#696) has a new entry by the time the old pty's late exit runs: that exit frees nothing of the new one's
  const ptyRecorder = createPtyRecorder({ records: ptyRecords, ptys, state: () => live?.state }); // #981
  const pool: PtyPool = ptyRecorder.pool({ ...ptyPool, start: (o) => ptyPool.start({ ...o, onExit: () => { if (!ptyPool.has(o.ptyId)) semaphores?.ended(o.ptyId); o.onExit(); } }) });
  const detected = deps.detected ?? createDetected(async () => EVERY_AGENT, EVERY_AGENT);
  // #961: every gh call of the daemon that passes no env of its own runs as accounts.github's login, through the exec, the machines and the
  // PR routes' gh alike; with the member absent each call is today's. The local machine is built on the bare exec: ghMachines wraps it once
  const ghEnv: GhEnv = () => ghEnvOf(account);
  const baseExec = deps.exec ?? execFileAsync;
  const exec: Exec = withGhEnv(baseExec, ghEnv);
  // #158: every task's machine; #931: a wsl: id off win32 gets a machine that refuses every call. listen() binds the port after this
  const hivePort = (): number => {
    if (boundPort === undefined) throw new Error('machine: listen() has not bound the port yet');
    return boundPort;
  };
  const findShell = deps.findShell ?? findPosixShell; // #1319: the machine's facts and what an activation writes read one lookup
  const localMachine = createLocalMachine({
    exec: baseExec, launch, ...spawnOptions, home, secret: deps.secret, agents: detected.agents, pluginDir: pluginRender.dir, lspDir: workerLsp.dir, // #947: what a RunSpec's workspace resolves to
    port: hivePort, findShell,
  });
  // wsl.exe and its runner, the server's: the distros' machines on win32 (#945) and GET /machines' listing (#946) share them
  const wslDeps: WslDeps = { command: ['wsl.exe'], run: (file, args, opts) => execFileBuffer(file, args, opts), env: process.env };
  // #1314: the Hive's own Node for a distro without one: one archive for every distro. Nothing is read or fetched until a distro needs it
  let tellNode = (_machine: MachineId): void => undefined; // set with machineDeps below
  const nodes = createHiveNodes({ home, pin: HIVE_NODE, onNode: (machine) => tellNode(machine), log: (line) => log.info(line) });
  const isStopped = unlessHeld(deps.isStopped ?? createIsStopped({ platform: process.platform, wsl: wslDeps }), nodes.stateOf); // #1320, #1314
  // #945: a distro's machine on win32 only; every process dependency is the server's, the env lent is the chosen login's (#961, #1329), and the
  // shims and the language are read at each start from the live config
  const creatingOn = new Set<{ machine: MachineId }>(); // #1400: the distros new workspaces' folders are being made on, before any saved workspace names them; one entry per creation
  const wsl = wslFactory(process.platform, {
    ...wslDeps, spawn: (file, args, opts) => spawn(file, args, opts),
    helperFile: helperBundle(), node: 'node', hivePort, secret: deps.secret, language: () => effectiveLanguage(),
    hiveNodes: nodes, isUsed: (distro) => {
      const id: MachineId = `${WSL_MACHINE_PREFIX}${distro}`;
      return [...creatingOn].some(({ machine }) => machine === id) || (live?.runtime.config.comb.workspaces.some((w) => w.machine === id) ?? false);
    },
    claudePlanSidebar: () => live?.runtime.config.claudePlanSidebar ?? false, // #1261: read before each agent run too
    editor: () => live?.runtime.config.editor, lspMuxFile: lspMuxBundle(), // #1348: read before each agent run
    shimWords: () => (live === undefined ? [] : shimWords(live.runtime.config, 'linux')), plugins: pluginRender, host: localMachine, ptys,
    hostCwd: home, lend: ghEnv, log: (line) => log.info(line),
  });
  // kept before ghMachines wraps it, so close() reaches every machine it made (decision 14)
  const registry = createMachines({ local: localMachine, platform: process.platform, wsl });
  const machines = ghMachines(deps.machines ?? registry, ghEnv);
  const machineFor: MachineFor = (activity) => machines.for(activity);
  // #982: process state like the sampler's; the workspaces are read at each measure, so a Settings save counts at the next one
  const worktreesSize = createWorktreesSize({ workspaces: () => live?.runtime.config.comb.workspaces ?? [], machineFor, startWorker: deps.sizeWorker, log, now: Date.now });
  // #1329: a distro's token, one holder per machine kept for the daemon's life, for a host whose gh has no login
  const distroTokens = new Map<MachineId, GhToken>();
  const distroToken = (machine: MachineId): GhToken => {
    const holder = distroTokens.get(machine) ?? createDistroGhToken({ exec: machineFor({ machine }).exec });
    distroTokens.set(machine, holder);
    return holder;
  };
  account.readDistros(distroToken);
  // A machine's own gh login, never the chosen account's nor a distro's that answers for the host (#1324, #1332)
  const ghOf = (machine: MachineId): GhToken => (machine === LOCAL_MACHINE ? account.machine : distroToken(machine));
  // The language servers (#780): processes of the Hive, on the console like the runs; the config and state are read per socket
  const lsp = createLspHost({ home, consoleStore, log, machineFor, schemas: createSchemaCatalog(), live: () => (live ? { config: live.runtime.config, state: live.state } : undefined) });
  const treeWatch = deps.treeWatch ?? createTreeWatch({ log, notify: notifyTree });
  // #959: the form may list with an auth it has not saved yet (setup in api): then the selection's holder would read as the wrong transport
  const settingsGql = deps.settingsGql ?? ((auth: GithubAuth): Gql => gqlFor(auth, { log, ...(auth === account.selection().auth ? { ghToken } : {}) }));
  // #333: a run's external MCP servers, its header values read at launch, so a value stored since reaches the next run
  const externalMcp = async (config: Config, workspace: string): Promise<RunMcpServer[]> => serversFor(config.mcp, await readCredentials(deps.credentialsEnv), workspace);
  // #1053: a GitLab host's stored account for the Hive's own calls: the decomposition's MR, the benchmark's and a removal's merged MR
  const gitlabAccessOf: GitlabAccess = (host) => gitlabAccess(host, deps.credentialsEnv);
  // #953: the accounts each pty's run resolved, for its life; the seam reads the live selection and the credential store at every spawn
  const runAccounts = createRunAccounts();
  // #962: the host's gh login rides with the selection: Copilot's account when accounts.copilot names none, never accounts.github's. Plan limits
  // and the evaluations, which are the host's, read it as is; accountDepsOn puts the run's own machine's in its place (#1332, #1333). #1049: a
  // workspace's GitLab origin is read on its own machine against the live gitlabHosts, at every spawn
  const accountDeps = (): AccountEnvDeps => ({
    accounts: live?.runtime.config.accounts ?? {}, credentials: () => readCredentials(deps.credentialsEnv), machineGithub: account.machine,
    gitlabOrigin: (workspace) => gitlabOriginHost(machineFor(workspace), workspace.path, live?.runtime.config.gitlabHosts ?? []),
  });
  const accountDepsOn = (machine: MachineId): AccountEnvDeps => ({ ...accountDeps(), machineGithub: ghOf(machine) });
  const accountSeam: AccountSeam = (run) => (deps.accountEnv ?? accountEnv)(run, accountDepsOn(run.machine));
  // #1333: the machine that has an agent or gh, for what belongs to no workspace
  const pickMachine = (wanted: Wanted) => agentMachine({ machines, platform: process.platform, wsl: wslDeps, detected, workspaces: () => live?.runtime.config.comb.workspaces ?? [] }, wanted);
  const codexModels = codexModelsCache(() => pickMachine('codex'), log); // #694: one per server; boot() starts its first read (#1334)
  // #1335: each account's login runs on the machine that has its CLI, this computer first. #955: claude setup-token in a pty of the daemon's
  // own, never the host's, whose scrollback ring would keep the token. #960: gh auth login on pipes, never a pty (a pty makes gh interactive),
  // under a scratch GH_CONFIG_DIR. Their env is a worker's: what a child of the Hive must not inherit dropped
  const places = accountPlaces({
    detected, pick: pickMachine, wsl: wslDeps, isStopped, log,
    local: {
      claude: { spawnPty: deps.spawnPty ?? NO_PTY, command: () => agentCommand('claude', process.platform, process.env), env: () => setupTokenEnv(withoutHiveEnv(process.env)), cwd: home },
      gh: { spawn, exec: execFileAsync, env: () => withoutHiveEnv(process.env), platform: process.platform, home, fs: { mkdir, rm } },
    },
  });
  const claudeAdd = createClaudeAdd({ place: places.claude, save: (name, cred) => saveClaudeCredential(name, cred, deps.credentialsEnv), log });
  const githubAdd = deps.githubAdd ?? createGithubAdd({ place: places.gh, store: (token) => storeGithubLogin(token, deps.githubLogin ?? {}), log });
  const startup = startupGuard(deps.runMode, { dispatch, log, worker: (ptyId) => workerOf(ptyId) }); // #1083; workerOf is declared below, read only once a run starts
  const spawner = createRunSpawner({ accountEnv: accountSeam, runAccounts, pool, log, dispatch, exitOf: (ptyId) => exitEvent(live, ptyId, machineFor), fail, isLive: (ptyId) => workerOf(ptyId) !== undefined, ptys, consoleStore, commandRuns, language: () => effectiveLanguage(), home, facts: wiring.facts, plugin: pluginRender, externalMcp, machineFor, startup }); // dispatch and fail are hoisted; workerOf is called later
  // #755: a commands stage's commands, each in a pty of its own; a Stop during index 0's setup is read off the live State once it ends
  const stageCommands = createStageCommandRunner({ pool, ptys, consoleStore, dispatch, prepare: spawner.prepare, current: (activityId) => live?.state.activities.find((a) => a.id === activityId)?.commands, machineFor, language: () => effectiveLanguage() });
  // #877: an evaluate stage's reviewers and judge, headless in the task's worktree; a Stop or a Quit aborts them
  const evaluator = createEvaluateRunner({
    exec, agents: detected.agents, accountDeps, log, dispatch, prepare: spawner.prepare, current: (activityId) => live?.state.activities.find((a) => a.id === activityId)?.evaluate,
    pluginDir: async (workspace) => { await pluginRender.ready(); return pluginRender.dir(workspace); }, ...(deps.headless === undefined ? {} : { headless: deps.headless }),
  });
  // #474: the benchmark's evaluations, in the background; a Quit aborts them beside the evaluate stage's. folderOf only sees ids the
  // service got from the State, but experimentFolder checks the shape anyway
  const benchQueue = serial(); // #478: the experiment routes and benchmark_draft write <home>/benchmark/ one at a time
  const benchVersion = async (): Promise<string> => (await pluginVersion(shippedPlugin)) ?? '';
  const benchEvaluator = createBenchEvaluator({
    latest: () => live?.state, dispatch, folderOf: (id) => experimentFolder(home, id), log, now: Date.now, config: () => live?.runtime.config,
    runDeps: benchRunDeps({ exec: execRun, accountDeps, ...(deps.headless === undefined ? {} : { headless: deps.headless }) }), evaluateRun: deps.benchmarkSeams?.evaluateRun,
  });
  // #472: the benchmark's loops, one per running experiment; a Quit aborts them before the evaluations they would start
  const benchRunner = createBenchRunner({ latest: () => live?.state, config: () => live?.runtime.config, dispatch, hiveDir: home, evaluator: benchEvaluator, log, now: () => new Date(), io: deps.benchmarkSeams?.io });
  // #1201: what a Quit cuts short of an experiment: its loop, asleep or not, or a run's evaluation
  const isInterrupted = ({ id, rounds }: Experiment): boolean => benchRunner.isLive(id) || rounds.some((r) => r.runs.some((run) => benchEvaluator.isEvaluating(run.token)));
  // The PR's transport (#207, #592): gh, as the selected login (#961), source or no source. Through an injected exec, so no test runs gh: a
  // write's stdin reaches it as `input`, and the wrapped exec adds the login's env. The real runner pipes the input itself.
  const gh: GhExec = deps.exec ? async (args, input) => (await exec('gh', args, input === undefined ? undefined : { input })).stdout : selectedGhExec(ghEnv);
  // #1329: gh on the machine of the workspace a call is for. 'local' is the gh above, and the client of every call for no workspace
  const githubOn = createGithubOn({ local: clientOf(gh), machineFor });
  const githubFor: GithubFor = (url, ref) => githubOn(live === undefined ? LOCAL_MACHINE : machineOfPr(live.state, live.runtime.config, url, ref));
  // #834: the CI of every task in a wait checking it, read on the timer apart from the poll, on each PR's machine (#1329)
  const ci = createCiReader({ github: githubFor, gitlab: gitlabAccessOf, machineFor, dispatch, log, state: () => live?.state });
  // #1240: the end of every approval, the merge of the task's PRs first where its stage asks; the read model is bound once the routes are
  let mergeModel: MergeHostDeps['readModel'];
  const approvals = createApprovalMerger({
    hosts: mergeHosts({ github: githubFor, gitlab: gitlabAccessOf, log, notifyPrReview, get readModel() { return mergeModel; } }),
    state: () => live?.state, config: () => live?.runtime.config, dispatch, log,
  });
  let live: Live | undefined; // hive mode: set by listen() once the port is bound (#466); setup mode: by the first POST /settings
  let semaphores: CommandSemaphores | undefined; // #798: the Command Semaphores at run time, created with the first config; never persisted
  // #798: every semaphore free, its empty entry published; dispatchInBackground reduces before its first await, so a turn reaches the State before the snapshot after it
  // #800, decisions 3 and 4: one install at a time, so an older one finishing late never deletes a newer one's shim; a failure is logged and
  // never fails the boot or the save, since a missing shim only means the command runs without its semaphore
  let shimsInstall: Promise<boolean> = Promise.resolve(true);
  // Answers whether every shim was written
  const installShims = (config: Config): Promise<boolean> => {
    shimsInstall = shimsInstall.then(() => installCommandShims(home, config, config.language ?? systemLanguage, shimInstall(process.platform, findShell()))).then(() => true, (err: unknown) => { log.error(`command shims: ${errorMessage(err)}`); return false; });
    return shimsInstall;
  };
  // #1319, #1337: the home's shims and shell init need a shell. isShellAwaited: the last write had none, so the first detection that finds one
  // writes them. One lookup per write, so the flag says what the files were written with
  let isShellAwaited = false;
  const writeHome = async (config: Config, port: number): ReturnType<typeof prepareHome> => {
    const shell = findShell();
    const written = await prepareHome(home, port, Object.values(runners), config.mcp.off, config.claudePlanSidebar, () => shell); // #924: every agent's own files, found or not, as hooks.json always was; #336: the global files drop a turned-off tool's block
    isShellAwaited = shell === undefined;
    return written;
  };
  // Never rejects. On the settings chain, with the config read inside it, so it never crosses a save; with no config the first save writes them.
  // Only the files: a whole activation would render the plugins again and dispatch
  const writeLateShell = async (): Promise<void> => {
    if (!isShellAwaited || findShell() === undefined) return;
    await queueSave(async () => {
      if (live === undefined || closing || !isShellAwaited) return;
      const { config, port } = live.runtime;
      try {
        await writeHome(config, port);
        isShellAwaited = !(await installShims(config)); // one that failed is logged there
      } catch (err) {
        log.error(`home: the shims were not written: ${errorMessage(err)}`); // still awaited: the next detection tries again
      }
    });
  };
  // #1337: the Windows installs. A job's end looks at the machine again as a check does: the lists, the gh login held, the files that wait for a shell
  const wingetHost: WingetHost = deps.winget ?? { platform: process.platform, find: () => findWinget(process.platform, process.env) };
  const installs = createWingetJobs({
    find: wingetHost.find, platform: process.platform, env: () => withoutHiveEnv(process.env), cwd: home, log,
    onState: (tool, state) => notifyMachineInstall({ machine: LOCAL_MACHINE, tool, state }),
    settle: async (tool) => {
      const lists = await detected.redetect();
      account.machine.invalidate();
      await writeLateShell();
      return isFound(tool, lists, findShell() !== undefined);
    },
  });
  // Only boot() calls this, after its event (#1429): a new line publishes itself at once, and that event is a reduction like any other
  const startSemaphores = (config: Config): void => {
    semaphores?.stop();
    semaphores = createSemaphores({ config, dispatch: dispatchInBackground, now: Date.now, pidAlive: isPidAlive });
  };
  // One device flow at a time: starting a second aborts the first's poll (its controller) and replaces the worker;
  // the one left behind stops hitting GitHub and can no longer write here even if a token was already in flight.
  let githubFlow: { pending?: DeviceCode; login?: string; error?: string; controller: AbortController } | undefined;
  let boundPort: number | undefined;
  let httpServer: HttpServer | undefined;
  let ptySocket: PtySocket | undefined; // the terminals' WebSocket (#407), on httpServer's upgrades
  let closing = false; // set by close(): a poll still in flight then is stale (isStale) and spawns nothing
  let pollTimer: NodeJS.Timeout | undefined;
  let planLimitsTimer: NodeJS.Timeout | undefined;
  let readModel = deps.readModel; // #180: close() closes it once
  let usage = deps.usage; // #271: close() closes it once
  let codexReadOn: MachineId | undefined; // #1334: the machine of Codex's last reading; none since the boot
  let planLimitsReasons: Partial<Record<AgentId, string>> = {}; // #929: the last failure logged per agent; a repeat is silent, a change and the recovery are one line each
  const clients = new Set<Response>();
  let saveChain: Promise<void> = Promise.resolve();
  let settingsChain: Promise<void> = Promise.resolve();
  // The Stop answers the server owes (#268): the Stop's own continue, and a held Stop that waits for approve, feedback, Parar or its window
  const held = createHeldStops((ptyId) => void dispatch({ type: 'approvalExpired', ptyId }), undefined, (ptyId) => void dispatch({ type: 'stopClosed', ptyId })); // #799
  // #805: one timer per run waiting out an API error; its retryDue carries the until it was armed for
  const backoffs = createBackoffTimers((ptyId, until) => void dispatch({ type: 'retryDue', ptyId, until }));

  // #226: the keep-awake process follows State.keepAwake after every reduction. A failure turns the flag off before it is reported: the
  // error's own dispatch would otherwise sync a still-set flag and spawn again (an unsupported platform would loop).
  const keepAwake = createKeepAwake({
    spawn: deps.keepAwakeSpawn ?? spawnKeepAwake,
    pid: process.pid,
    platform: process.platform,
    onFailure: (err) => {
      void dispatch({ type: 'setKeepAwake', on: false })
        .then(() => fail('Keep awake failed', err))
        .catch((e) => log.error(`keep awake: ${errorMessage(e)}`));
    },
  });

  function eventsPayload(): EventsPayload {
    if (!live) return { configured: false };
    const now = Date.now();
    return { ...live.state, effective: effectiveLimits(live.state, now), picks: nextPicks(live.state, now) };
  }

  const workerOf = (ptyId: string): Worker | undefined => live?.state.workers.find((s) => s.runId === ptyId);
  // #876: a captured run's own tmp dir (Copilot's instructions). It has no pty of the Hive's, so launchInternalPty's dropTmp never runs for it;
  // no process uses it as TMPDIR (the agent keeps its terminal's), so no retry. A failure only leaves a stray dir the OS purges
  const dropCapturedTmp = (ptyId: string): Promise<void> =>
    rm(runTmpDir(ptyId, pathsOf(process.platform)), { recursive: true, force: true }).catch((err: unknown) => log.error(`captured run tmp: ${errorMessage(err)}`));
  // #927: a live run's own runner's pattern; a run already gone has no agent to read, and its bare pty id is in every agent's argv (Claude's
  // <id>.mcp.json path, Codex's x-hive-pty header)
  const strayOf = (ptyId: string): string => {
    const worker = workerOf(ptyId);
    return worker === undefined ? ptyId : runners[ranAgent(worker)].strayPattern(ptyId);
  };

  // What the UI and the status line speak: the saved config's language, else the system's. Setup mode reads the fallback config too.
  const effectiveLanguage = (): Language => (live?.runtime.config ?? deps.setupFallback?.config)?.language ?? systemLanguage;

  let sent: ReturnType<typeof picksSent>; // #1394: the limits and the picks the pages show now
  function broadcast(): void {
    const payload = eventsPayload();
    sent = picksSent(payload);
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) res.write(data);
  }

  // #1394: a delay that ends, a budget window that moves on and a rule that fires by the clock change the picks with no event to say so
  function broadcastIfMoved(): void {
    if (!isDeepStrictEqual(picksSent(eventsPayload()), sent)) broadcast();
  }

  // A task's review file changed (#591): a named event, so the page's onmessage and the menu bar's frame reader never read it as a State
  function notifyReview(taskId: string): void {
    const data = `event: review\ndata: ${JSON.stringify({ type: 'review', taskId })}\n\n`;
    for (const res of clients) res.write(data);
  }

  // A workspace's local review file changed (#344): the same named event, telling itself apart by its workspace field
  function notifyLocalReview(workspace: string): void {
    const data = `event: review\ndata: ${JSON.stringify({ type: 'review', workspace })}\n\n`;
    for (const res of clients) res.write(data);
  }

  // A workspace's proposal file changed or went (#1405): a named event as review's; the page asks for the rest
  function notifyProposal(workspace: string): void {
    const data = `event: proposal\ndata: ${JSON.stringify({ type: 'proposal', workspace })}\n\n`;
    for (const res of clients) res.write(data);
  }

  // A PR's review file changed, or a write reached GitHub (#592): a named event as review's, so no State reader takes it for one
  function notifyPrReview(url: string): void {
    const data = `event: prReview\ndata: ${JSON.stringify({ type: 'prReview', url })}\n\n`;
    for (const res of clients) res.write(data);
  }

  // #180: a repository's rows changed in the read model; the kinds let a view reload only for its own
  function notifyReadModel(repository: string, kinds: SyncKind[]): void {
    const data = readModelEvent(repository, kinds);
    for (const res of clients) res.write(data);
  }

  // A console channel was added or a run's status changed (#780): the page lists channels by GET /console and learns here, since a format run
  // or a language server is no pty it could watch. A named event as review's; it carries nothing to read.
  function notifyConsole(): void {
    for (const res of clients) res.write('event: console\ndata: {"type":"console"}\n\n');
  }

  // A leased tree changed (#502): a named event as review's, one per activity on that root, so no State reader takes it for one
  function notifyTree(change: TreeChange): void {
    const data = `event: tree\ndata: ${JSON.stringify(change)}\n\n`;
    for (const res of clients) res.write(data);
  }

  // An install's state changed (#780): a named event, as review's, so no State reader takes it for one. A server's settled state changes what
  // the workers' plugins can launch (#803); a progress tick changes nothing. Not awaited: write never rejects, and nothing waits on it
  function notifyEditorInstall(event: EditorInstallEvent): void {
    const data = `event: editorInstall\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) res.write(data);
    if (live !== undefined && settles(event)) void workerLsp.write(live.runtime.config);
  }

  // An install through winget changed (#1337): a named event, as editorInstall
  function notifyMachineInstall(event: MachineInstallEvent): void {
    const data = `event: machineInstall\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) res.write(data);
  }

  // An install's terminal on a distro ended (#1338): a named event, as review's, that carries the answer. A page could not ask for it, since
  // GET /machines leaves a distro no workspace uses unread
  function notifyMachines(event: MachinesEvent): void {
    const data = `event: machines\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) res.write(data);
  }

  // A task the reduction dropped from the State takes its review file with it (#591), whatever route or rule dropped it, a stage change aside
  function dropReviews(prev: State, next: State, event: HiveEvent): void {
    for (const id of droppedReviews(prev, next, event)) void reviews.remove(id).catch((err: Error) => log.error(`review ${id}: ${err.message}`));
    // #592: the tasks' PRs take their review files, unless a task still in the State holds the link; logged by number, never the link
    for (const url of droppedPrReviews(prev, next, event)) void prReviews.remove(url).catch((err: Error) => log.error(`pr review #${prNumber(url)}: ${err.name}`));
  }

  // Serializes writes: dispatch calls can overlap (a hook arriving mid-poll, a worker exit landing
  // inside a kill effect), and two concurrent saveState calls would race on the same state.json.tmp.
  // Chaining onto saveChain queues them, and reading `live` inside the .then ensures a queued save
  // always persists the latest.
  function persist(): Promise<void> {
    saveChain = saveChain
      .then(() => (live ? saveState(home, live.state) : undefined))
      .catch((err: Error) => log.error(`persist failed: ${err.message}`));
    return saveChain;
  }

  // #808: `size` is the grid the page sent with the request behind this event: the spawns this one reduction emits start at it, and no
  // other dispatch (a nested exit, a background one, a later one) carries it
  async function dispatch(event: HiveEvent, size?: TerminalSize): Promise<Effect[]> {
    if (!live) return [];
    // #1314: a Quit ends what a start waits for. That is no failure of the run: recorded as one, the next boot would not resume it (#283)
    if (closing && FAILED_STARTS.includes(event.type)) { log.info(`${event.type} dropped: closing`); return []; }
    log.debug(describeEvent(event));
    const prev = live.state;
    const result = reduce(prev, event);
    // Pinned here, before any await: a background dispatch (dispatchInBackground, #476) can still be running its effect
    // loop below when a later save swaps live.runtime out from under it. Every effect of this one reduction resolves
    // sources against the runtime this event actually reduced against, never whatever live.runtime holds by the time it runs.
    const runtime = live.runtime;
    live = { runtime, state: result.state };
    ptyRecorder.sync(result.state); // #981: the shim's exit report, a refused register and a Stop all end a captured run here; a SessionStart gives a session its branch
    if (event.type === 'exit' || event.type === 'spawnFailed') runAccounts.drop(event.ptyId); // #953: a run's accounts live as long as it does
    if (event.type === 'exit') semaphores?.ended(event.ptyId); // #798: a captured session ending inside its terminal frees what its run holds
    backoffs.sync(result.state.workers); // #805: a new wait arms its timer, a resumed or gone run's goes
    keepAwake.sync(result.state.keepAwake === true); // #226: every path that sets or clears it; before the effects, so the shutdown's drain releases it first
    dropReviews(prev, result.state, event);
    // Transitions are derived here, not in the reducer: one place covers every rule, current or future, and the reducer stays pure.
    for (const line of describeChanges(prev, result.state)) log.info(line);
    wiring.afterDispatch(prev, result.state, event); // the same transition's structured facts (#742)
    if (result.effects.length > 0) log.debug(`effects: ${result.effects.map(describeEffect).join('; ')}`);
    await persist();
    broadcast();
    // #742: a prompt the Hive is about to type is counted before its UserPromptSubmit can arrive
    for (const effect of result.effects) { wiring.onEffect(effect); await runEffect(effect, runtime, size); }
    return result.effects;
  }

  async function fail(context: string, err: unknown): Promise<void> {
    const message = `${context}: ${errorMessage(err)}`;
    log.error(message);
    await dispatch({ type: 'error', message });
  }

  // #812 decision 4: the one entry a source's rate limit is reported through: the poll, the effects, the write routes and the read model loop
  async function reportRetry(source: string, until: string): Promise<void> {
    await dispatch({ type: 'sourceBackoff', source, until });
  }

  // #812 decisions 8, 9: a call the source rate limited reports its retry first; the caller then fails exactly as it always has
  async function retryOf(source: string, err: unknown): Promise<void> {
    // Never throws: a failed report must not swallow the failure the caller records right after it
    if (isRateLimited(err)) await reportRetry(source, err.retryAt).catch((e: unknown) => log.error(`source ${source} backoff: ${errorMessage(e)}`));
  }

  // #1256: one set of start reads for the daemon, so the fill's effect and a manual start share the in-flight reads; the budget is the fill's
  const startReads = createStartReads({ log, reportRetry });

  // Fires an event's effects without making the caller wait on them (#476): dispatch reduces and assigns live.state
  // synchronously before its first await, so the state this event produces is already there once this call returns; only the
  // effects (deleteActivity, sourceAction, spawn) that reduction can emit run in the background. Each effect already reports its own
  // failure through fail(); the catch here is a net for a bug in dispatch itself, never a source or spawn failure.
  function dispatchInBackground(event: HiveEvent): void {
    void dispatch(event).catch((err) => log.error(`background dispatch: ${errorMessage(err)}`));
  }

  // `runtime` is the one dispatch pinned for this batch (#476): every source lookup below resolves against it, never against
  // whatever live.runtime holds by the time this particular effect runs.
  async function runEffect(effect: Effect, runtime: Runtime, size?: TerminalSize): Promise<void> {
    switch (effect.type) {
      case 'setColumn': {
        const name = itemSource(effect.itemId) ?? '';
        const source = runtime.sources.get(name);
        if (!source) { // the source was removed in Settings (#180): nothing to write to
          log.info(`${describeEffect(effect)} dropped: no source`);
          return;
        }
        await wiring.sourceAction(live?.state, effect.itemId, 'move', source.setColumn(effect.itemId, effect.column)) // source.action (#742)
          .then(() => log.info(`${describeEffect(effect)} ok`))
          .catch(async (err) => { await retryOf(name, err); await fail(`source.setColumn(${effect.column})`, err); });
        return;
      }
      case 'sourceAction':
        await runSourceAction(runtime, effect);
        return;
      case 'kill':
        log.info(describeEffect(effect));
        spawner.abortSetup(effect.ptyId); // a Stop during the run's worktree setup kills its running step (#351)
        // Awaited: a spawn of the same slug later in this batch only starts once the session is gone (no `duplicate session`).
        // Unknown to the pool (started by a previous Hive): nothing to signal, free the worker ourselves.
        if (!(await pool.kill(effect.ptyId))) await dispatch(await exitEvent(live, effect.ptyId, machineFor));
        return;
      case 'spawn':
        // A spawn queued behind a slow effect can reach here after close() began (#476): pool.killAll() already ran, and
        // this child would outlive it. Dropped, not started.
        if (closing) { log.info(`${describeEffect(effect)} dropped: closing`); return; }
        log.info(describeEffect(effect));
        await spawner.spawn(runtime, effect, size).catch((err) => fail(`spawn ${effect.activity.slug ?? ''}`, err));
        return;
      case 'spawnTerminal':
        if (closing) { log.info(`${describeEffect(effect)} dropped: closing`); return; }
        log.info(describeEffect(effect));
        // #696: awaited, so a wake answers its run once the pool holds it; a failure before the pty (its files) sleeps it again, the reason in the bar
        await spawner.spawnTerminal(runtime, effect, size).catch((err: unknown) => dispatch({ type: 'spawnFailed', ptyId: effect.terminal.terminalId, message: err instanceof AccountError ? refusalLine(err) : errorMessage(err) }));
        return;
      case 'stageCommand': // #755: one command of a commands stage; its pty's end answers stageCommandEnded, so this awaits only its start
        if (closing) { log.info(`${describeEffect(effect)} dropped: closing`); return; }
        log.info(describeEffect(effect));
        await stageCommands.run(runtime, effect).catch((err: unknown) => dispatch({ type: 'stageCommandsRefused', activityId: effect.activity.id, ptyId: effect.ptyId, message: errorMessage(err) }));
        return;
      case 'readBlockers': { // #1256: the live read before the fill starts the task; its answer fills again. In the background: a read never holds the batch
        if (closing) return;
        const source = runtime.sources.get(effect.source);
        const task = live?.state.tasks.find((c) => c.item.itemId === effect.itemId && c.item.source === effect.source);
        if (!source || !task) { log.info(`${describeEffect(effect)} dropped: no source or task`); return; } // removed in Settings (#180), or gone since
        void startReads.forFill(effect.source, source, task, live?.state.syncs ?? {})
          .then((event) => (event === undefined ? undefined : dispatch(event)))
          .catch((err: unknown) => log.error(`${describeEffect(effect)}: ${errorMessage(err)}`));
        return;
      }
      case 'ciRead': // #834: the wait's first read, at once; the timer reads it after
        if (closing) return;
        log.info(describeEffect(effect));
        await ci.readOne(effect.activityId);
        return;
      case 'ciRerun': // #834: gh calls of up to 60 s each: the batch never waits on them
        log.info(describeEffect(effect));
        void ci.rerun(effect);
        return;
      case 'ciCollect': // #834: always ends in ciFailed
        log.info(describeEffect(effect));
        void ci.collect(effect);
        return;
      case 'evaluate': // #877: minutes of headless runs: the batch never waits on them
        if (closing) { log.info(`${describeEffect(effect)} dropped: closing`); return; }
        log.info(describeEffect(effect));
        void evaluator.run(runtime, effect);
        return;
      case 'abortEvaluate': // #877: a setup in flight is keyed by the run id, as readyWorktree prepared it
        log.info(describeEffect(effect));
        spawner.abortSetup(effect.runId);
        evaluator.abort(effect.runId);
        return;
      case 'spawnSession':
        if (closing) { log.info(`${describeEffect(effect)} dropped: closing`); return; }
        log.info(describeEffect(effect));
        await spawner.spawnSession(runtime, effect, size).catch((err) => fail(`session ${effect.activity.slug ?? effect.activity.workspace}`, err));
        return;
      case 'dropCopiedTranscript': // #587: the new session has its own transcript, or never opened; a failure only leaves a stray file
        log.info(describeEffect(effect));
        // the effect names no activity; the local one until node 8
        await dropCopiedTranscript(machines.local, effect.dir, effect.sessionId, log).catch((err) => log.error(`transcript copy ${describeEffect(effect)}: ${errorMessage(err)}`));
        return;
      case 'removeTranscripts': // #494: the reducer already forgot the session; the dir is the activity's as the clear saw it
        log.info(describeEffect(effect));
        await removeTaskTranscript(machineFor(effect.activity), taskWorkspace(runtime.config, effect.task)?.path, effect.task, effect.activity, undefined, effect.session, log);
        return;
      case 'forgetScrollback': // #672: a sleeping run's transcript, once its tab closed, its session continued or it fell out of the last SLEPT_MAX
        log.info(describeEffect(effect));
        ptys.forget(effect.ptyId);
        return;
      case 'readCwd': { // #696: the shell's cwd read before its kill, so the terminal wakes where it was; unreadable keeps the held one
        log.info(describeEffect(effect));
        const cwd = await shellCwd(terminalMachine(live?.state, machineFor, effect.terminalId), effect.terminalId);
        await dispatch({ type: 'sleepTerminal', terminalId: effect.terminalId, ...(cwd === undefined ? {} : { cwd }) });
        return;
      }
      case 'dropTerminalFiles': // #696: a forgotten terminal's ring and history; a failure only leaves a stray file
        log.info(describeEffect(effect));
        ptys.forget(effect.terminalId);
        await removeTerminalFiles(home, effect.terminalId).catch((err) => log.error(`${describeEffect(effect)}: ${errorMessage(err)}`));
        return;
      case 'killCaptured': // #696: the agent the shim started, by its runner's stray pattern (Claude's: its --mcp-config path, <runId>.mcp.json): a
        // session id also matches a `claude --resume <id>`, a tail or a grep elsewhere, and a /clear changes it. The exit frees the worker even when pkill missed
        log.info(describeEffect(effect));
        await killStray(strayOf(effect.ptyId), exec, process.platform).catch((err) => fail('kill', err));
        await dispatch(await exitEvent(live, effect.ptyId, machineFor));
        await dropCapturedTmp(effect.ptyId); // #876: the shim's exit report after the kill finds no worker left
        return;
      case 'captureCheckpoint': { // #619: awaited, so a continue later in this batch answers the Stop only after the capture; a failure is logged
        log.info(describeEffect(effect));
        const workspace = taskWorkspace(runtime.config, effect.task);
        if (workspace) await recordCheckpoint({ machineFor, log, dispatch, latest: () => live?.state }, { repo: workspace.path, activity: effect.activity, task: effect.task, stage: effect.stage, ended: effect.ended });
        return;
      }
      case 'continue': {
        log.info(describeEffect(effect));
        // a new stage starts here (#283); recordStart keeps a stage's first start (#812), so feedback and a handoff keep theirs (#134)
        await spawner.recordStart(runtime, effect.activity, effect.task, effect.stage.name);
        const reason = effect.prompt ?? stagePrompt(effect.stage, effect.task, effect.result, effect.activity.base);
        // the run's prompt file follows the stage, so the file shows what the worker was last told; the reply is what carries it
        await writePrompt(runtime.promptsDir, effect.activity.slug ?? '', reason).catch((err) => fail(`prompt ${effect.activity.slug ?? ''}`, err));
        held.answer(effect.ptyId, { decision: 'block', reason });
        return;
      }
      case 'hold': held.extend(effect.ptyId, effect.until); return; // the Stop's own handler waits; a later hold (Estender) moves its timer (#268)
      case 'release': held.answer(effect.ptyId); return; // no decision (#268): the window ran out, or the run is being stopped
      case 'input': // typed into a live run's pty: a free session's feedback (#483) or a retry's continue (#805); never dropped while closing: it spawns nothing
        log.info(describeEffect(effect));
        // a pty gone since the reduce (unknown, or its fd already closed: EBADF): the task already left approval and the session's exit is
        // reduced next; the user can send again. Never the text in the line.
        try {
          if (ptys.write(effect.ptyId, bracketedPaste(effect.text))) wiring.typed(effect.ptyId); // #742: only text that reached the pty is the Hive's prompt
          else log.info(`${describeEffect(effect)} dropped: no pty`);
        } catch (err) {
          log.error(`${describeEffect(effect)} failed: ${(err as Error).message}`);
        }
        return;
      case 'deleteActivity': {
        log.info(describeEffect(effect));
        const { activity, task, scope } = effect;
        const activityId = activity.id;
        // In the task's own workspace (#179); none, or one gone, is a failure a manual start retries, like a git refusal. What goes is the scope's (#236).
        const clean = async (): Promise<void> => deleteActivityOnDisk({ workspace: requireWorkspace(runtime.config, task), activity, task, sessions: live ? sessionsOf(live.state, task.item.itemId) : [], prs: live ? recordOf(live.state, activity.id)?.prs ?? [] : [], branch: branchFor(runtime.config, task.item), scope, gitlabHosts: runtime.config.gitlabHosts }, { log, language: effectiveLanguage, ptys, consoleStore, dispatch, facts: wiring.facts, machineFor, gitlabAccess: gitlabAccessOf });
        // Awaited, like kill: the answer is reduced inside this batch, so the next tick sees the task moved or errored, never mid-deletion.
        await clean().then(
          () => dispatch({ type: 'activityDeleted', activityId }),
          (err: unknown) => dispatch({ type: 'deleteActivityFailed', activityId, message: errorMessage(err) }),
        );
        return;
      }
      case 'shutdown': // the reducer already disarmed: a failure is shown, and re-arming retries (#233)
        log.info(describeEffect(effect));
        try { const [file, args] = shutdownCommand(process.platform); await exec(file, [...args]); } // an unsupported platform throws into the bar too (#658)
        catch (err) { await fail('Shutdown failed', err); }
        return;
    }
  }

  // A clean Quit (#696): every live plain terminal reads its cwd and sleeps before the kills, so the next boot wakes it where it was
  async function sleepTerminals(runtime: Runtime): Promise<void> {
    for (const terminal of live?.state.terminals ?? []) {
      if (isPlainTerminal(terminal) && terminal.asleep === undefined) await runEffect({ type: 'readCwd', terminalId: terminal.terminalId }, runtime);
    }
  }

  // #353: the items a leaving action closed, so a poll whose read began before the close cannot bring them back
  const leftItems = createLeftItems();

  // The renames of the save that replaced each runtime (#1393): an effect keeps the runtime and the ids it was reduced with (#476), so its answer
  // is taken to the id its task has now. Kept per runtime, so a new source that takes an old name is never mistaken for the renamed one
  const replaced = new WeakMap<Runtime, { renames: Record<string, string>; by: Runtime }>();
  const idSince = (runtime: Runtime, id: string): string => {
    const next = replaced.get(runtime);
    return next === undefined ? id : idSince(next.by, renamedId(id, next.renames));
  };

  // #286, #515: the source takes an action of a stage's onStart / onFinish. Awaited like the delete activity, so the answer lands inside this batch:
  // a leaving action closes the task once the source confirms (task and session go, the worktree stays), a refusal is logged and handed back
  // as sourceActionFailed with the adapter's words and whether the refused action was the leaving one. A transient error is made again first, four attempts at most (#1075); a rate limit goes to the source backoff as before. No source (removed in Settings, #180): nothing to write, and a leaving task is closed instead of left stuck.
  async function runSourceAction(runtime: Runtime, effect: Extract<Effect, { type: 'sourceAction' }>): Promise<void> {
    const name = itemSource(effect.itemId) ?? '';
    const idNow = (): string => idSince(runtime, effect.taskId); // read at each use: a save may rename the source while the action is in flight
    const taskNow = (): Task | undefined => live?.state.tasks.find((c) => taskId(c) === idNow());
    // #1393: an earlier action of this end was refused, so the task stays: writing the next one, an archive say, would lose it
    if (effect.end !== undefined && taskNow()?.leaving !== true) {
      log.info(`${describeEffect(effect)} skipped: the task no longer leaves`);
      return;
    }
    const leaves = effect.end === undefined ? isLeaving(effect.action) : effect.end === 'last';
    // #353: the close time is the source's ok, not the action's start: a read begun while the write was in flight can still see the item.
    // Without a source nothing changed on one, so there is nothing to record
    const leave = async (applied: boolean): Promise<void> => {
      if (!leaves) return;
      const id = idNow();
      if (applied) leftItems.record(itemSource(id) ?? '', id, Date.now());
      // #856: only the source's ok confirms the close; with no source nothing was confirmed and today's guard decides
      await dispatch(applied ? { type: 'closeTask', taskId: id, confirmed: true } : { type: 'closeTask', taskId: id });
    };
    const source = runtime.sources.get(name);
    if (!source) {
      log.info(`${describeEffect(effect)} dropped: no source`);
      await leave(false);
      return;
    }
    const task = taskNow();
    const url = task?.item.url ?? ''; // #568: an issue off the Project is reached by its url
    const target: SourceActionTarget = { action: effect.action.type, task: task?.item.id ?? effect.taskId, taskId: effect.taskId };
    const retry = { sleep: deps.sourceActionSleep ?? delay, warn: (line: string) => log.warn(line) };
    try {
      // source.action (#742) records the whole retried call once; the task keeps its leaving mark through the waits (#1075 decision 2)
      await wiring.sourceAction(live?.state, idNow(), effect.action.type, applyRetrying(() => source.apply(effect.itemId, effect.action, url), target, retry));
    } catch (err) {
      await retryOf(name, err);
      await fail(sourceActionContext(target), err); // #1075 decision 8: the task named in hive.log and on the bar
      await dispatch({ type: 'sourceActionFailed', taskId: idNow(), message: sourceActionMessage(effect.action.type, errorMessage(err)), leaving: effect.end !== undefined || isLeaving(effect.action) });
      return;
    }
    log.info(`${describeEffect(effect)} ok`);
    await leave(true);
  }

  // A save can replace the runtime while a poll is in flight (the poll after a save is not awaited, #59): what that
  // poll listed belongs to the old source and is dropped, error included; the new runtime's own poll is already on its way.
  // Same for a poll that outlives close(): its tasks would spawn a worker after killAll(), a child that outlives the Hive.
  const isStale = (runtime: Runtime): boolean => closing || live?.runtime !== runtime;

  // The poll after a save is not awaited: POST /settings already validated and wrote the config, so it answers now and the
  // tasks (and plan limits) reach the dashboard through the SSE stream once this settles (#59). poll() and
  // refreshPlanLimits() answer their own errors; the catch is the net for a bug in either, never a source failure.
  function pollInBackground(andThen?: () => Promise<unknown>): void {
    poll().then(andThen).catch((err) => log.error(`background poll: ${errorMessage(err)}`));
  }

  // Every named source (all by default) in parallel (#180): a slow or failing source never holds the others. With no sources (#132) the
  // source-less poll still runs: it drives the fill and `after`. The worktree and session checks run once, after every source answered.
  async function poll(names?: string[], manual: string[] = []): Promise<void> {
    const runtime = live?.runtime;
    if (!runtime) return;
    for (const itemId of manual) bornManual.add(itemId);
    try {
      if (runtime.sources.size === 0) await dispatch({ type: 'poll', items: [] });
      const chosen = [...runtime.sources].filter(([name]) => names === undefined || names.includes(name));
      await Promise.allSettled(chosen.map(([name, source]) => pollSource(runtime, name, source)));
      if (isStale(runtime)) return;
      await dropGoneWorktrees();
      await refreshPrStates(); // under the same stale check (#207)
    } finally {
      for (const itemId of manual) bornManual.delete(itemId); // only this poll's reach: an item it did not list enters later with auto on
    }
  }

  // Items a Start dialog created on a source (#846): they enter with auto off, as the hive path creates, so the fill of the poll that brings them
  // in leaves them for their creator. An id goes once its item was listed, and from then on, while the task is new, each poll gives it its rule's auto (#688).
  const bornManual = new Set<string>();
  const unattended = (listed: SourceItem): SourceItem => {
    if (!bornManual.delete(listed.item.itemId)) return listed;
    return { ...listed, item: { ...listed.item, autoOnEntry: false } };
  };

  // One source's poll: its tasks, or its failure kept on its own status (the others go on), then its quota, read after every real poll.
  async function pollSource(runtime: Runtime, name: string, source: Source): Promise<void> {
    try {
      const startedAt = Date.now(); // #353: before the read, so an item a leaving action closes while it runs is told apart
      const listed = await wiring.polled(name, source.listItems()); // source.polled or source.poll_failed (#742)
      if (isStale(runtime)) return;
      const tree = source.tree?.(); // #1213: taken with the listing it belongs to, before an await lets another read replace it
      const items = leftItems.filter(name, startedAt, listed);
      const kept = new Set(items);
      for (const { item } of listed.filter((entry) => !kept.has(entry))) log.debug(`poll source=${name} dropped ${item.itemId}: closed after the read began`);
      const reads = live === undefined ? [] : await readUnlisted(source, unlistedStarted(live.state, name, items), log); // #568: before the dispatch, so the reducer stays pure
      if (isStale(runtime)) return;
      log.info(`poll source=${name} items=${items.length}`);
      await dispatch({ type: 'poll', source: name, items: items.map(unattended), ...(reads.length === 0 ? {} : { reads }), ...(tree === undefined ? {} : { tree }) });
    } catch (err) {
      if (isStale(runtime)) return;
      const message = errorMessage(err);
      log.error(`source ${name}: ${message}`);
      await retryOf(name, err); // #812 decision 9: the wait, then the error beside it
      await dispatch({ type: 'pollFailed', source: name, message });
    }
    if (!isStale(runtime)) await refreshQuota(name, source); // success or failure: the reset time matters most when the limit just hit
  }

  // After every poll: a stopped task whose worktree left the disk behind the Hive's back gets the gone mark (#208), which hides its session
  // button; the path, the branch and the sessions stay. A running one is not checked, its worker is inside. A marked
  // task is not checked again, nor a local task (#444): its folder is the workspace itself. One dispatch per task.
  async function dropGoneWorktrees(): Promise<void> {
    const state = live?.state;
    const stopped = (state?.activities ?? []).flatMap((a) => (a.kind === 'task' && a.worktree !== undefined && !a.local && !a.worktreeGone
      && a.workerId === undefined ? [{ id: a.id, worktree: a.worktree }] : []));
    for (const { id, worktree } of stopped) {
      if (!(await exists(worktree))) await dispatch({ type: 'worktreeGone', activityId: id });
    }
  }

  // Diagnostic only: a failed read is logged and never masks the source error or drops the poll.
  async function refreshQuota(name: string, source: Source): Promise<void> {
    try {
      const quota = await source.quota?.();
      if (quota) await dispatch({ type: 'sourceQuota', source: name, quota });
    } catch (err) {
      log.error(`source ${name} quota: ${errorMessage(err)}`);
    }
  }

  // After every poll (#207): GitHub's open PRs in one query and GitLab's MRs through each host's account (#1052). Diagnostic like refreshQuota:
  // a failure is logged and every PR keeps its last known state; the next poll tries again
  async function refreshPrStates(): Promise<void> {
    const gitlab = deps.gitlab ?? gitlabAccessOf;
    await pollPrStates({ state: () => live?.state, github: githubFor, gitlab, dispatch, log, pollPrActivity: wiring.pollPrActivity });
  }

  // Info, not error: an API-key user has no OAuth token by design and sees the reason in hive.log once, not every 5 min. The reason never
  // carries the token or a response body
  function notePlanReason(agent: AgentId, reason: string | undefined): void {
    if (planLimitsReasons[agent] === reason) return;
    log.info(`plan limits ${agent}: ${reason ?? 'ok'}`);
    planLimitsReasons = { ...planLimitsReasons, [agent]: reason };
  }

  // Every agent with plan limits (#929), or only `agents` (#223, a chip's ↻): one rateLimits event per reading; a failing agent keeps its
  // last value. `replace`: the usage group's refresh, whose reading is taken whole (see setRateLimits); the timer's is merged. A reason only
  // when no agent gave a reading. Only the agents read note their reason, so one agent's ↻ never clears another's logged failure
  async function refreshPlanLimits(replace = false, agents?: readonly AgentId[]): Promise<string | undefined> {
    const read = deps.readPlanLimits;
    if (!read || !live) return undefined;
    // #949: an agent Settings turns off is never read, nor its failure logged; with none left no endpoint was asked, so nothing failed
    // #957: nor Claude while a named account is selected: the usage endpoint refuses its setup token, and its workers' status lines are the reading
    const { agentEnabled: enabled, accounts } = live.runtime.config;
    const wanted = planLimitAgents(agents).filter((agent) => enabled[agent] && !(agent === 'claude' && accounts.claude !== undefined));
    // #1334: Codex's reading is on the machine that has it; with none, Codex is not asked, as a disabled agent is not
    const picked = wanted.includes('codex') ? await pickMachine('codex') : undefined;
    const codexMachine = picked !== undefined && 'machine' in picked ? picked.machine : undefined;
    const asked = codexMachine === undefined ? wanted.filter((agent) => agent !== 'codex') : wanted;
    if (asked.length === 0) return undefined;
    const { readings, failures } = await read(asked, accountDeps(), codexMachine); // #962: the live selection, the store and gh's login, as a run reads them
    for (const agent of asked) notePlanReason(agent, failures.find((f) => f.agent === agent)?.reason);
    for (const { agent, rateLimits } of readings) {
      // #1334: another machine may be another login, whose windows never merge into the held ones. The saved reading does not say its machine, so
      // the first one after a boot replaces it too
      const isMoved = agent === 'codex' && codexReadOn !== codexMachine?.id;
      if (agent === 'codex') codexReadOn = codexMachine?.id;
      await dispatch({ type: 'rateLimits', agent, rateLimits, replace: replace || isMoved });
    }
    if (readings.length > 0) return undefined;
    return failures[0]?.reason ?? (replace ? NO_PLAN_READING : undefined); // the refresh says so; the timer just has nothing to merge
  }

  // Every boot, both paths (bootHive and the first POST /settings): strays of a previous Hive die, then the boot reducer closes every run.
  // #1429: the startup dispatches nothing before the boot event. Every reduction runs the epic pass, so an earlier one takes a due epic to the
  // end and the boot then finds an end in flight that no dead Hive left
  async function boot(saved: State): Promise<void> {
    await killStrays(saved);
    if (live) live = { ...live, state: trustedCopies(live.state, live.runtime.config, machineFor) }; // before boot drops the marks' files (#587)
    // Reduced before this returns; only the save and the effects run on: an end resumed here may retry its source for 17 s or wait for git (#1429)
    dispatchInBackground({ type: 'boot' });
    if (live) startSemaphores(live.runtime.config);
    await restoreScrollbacks(home, live?.state.terminals ?? [], ptys.restore); // #696: each sleeping terminal's tab replays its saved ring
    wiring.booted(createdAt);
    codexModels.list(); // #1334: not sooner: the pick asks the distros of the saved workspaces first, and a distro's helper needs the bound port. Not awaited
  }

  // Only the timer asks shouldPoll, per source (#180); /sources/refresh, configure, reconfigure and boot always poll every source: whoever asked
  // wants the answer now. With no sources every tick runs the source-less poll: it costs no network.
  async function tick(): Promise<void> {
    if (!live) return;
    const { state, runtime } = live;
    if (state.shutdown) await dispatch({ type: 'tick' }); // #233: a worker waiting for the user sends no hook, so the clock closes it
    const now = Date.now();
    const due = [...runtime.sources.keys()].filter((name) => shouldPoll(state, name, now));
    if (runtime.sources.size === 0 || due.length > 0) await poll(due);
    await Promise.all([ci.readAll(), approvals.readAll()]); // #1240: a running approval's merge one step on; #834: every tick, whatever shouldPoll says: a task holding no worker can delay the poll up to 5 minutes
    broadcastIfMoved(); // it starts no task: the fill runs on events, as before
  }

  // On the worker's own machine (#948): a distro's worktree path means nothing to the host's git, so a host read left its branch unknown
  async function resolveBranch(ptyId: string, cwd: string): Promise<string | undefined> {
    const worker = workerOf(ptyId);
    const activity = worker && live ? activityOfWorker(live.state, worker) : undefined;
    try {
      const { stdout } = await machineFor(activity ?? {}).exec('git', ['-C', cwd, 'branch', '--show-current']);
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  // Any local process can hit /hooks/event: a transcript path is honoured only when it is the worker's own, so a forged hook cannot turn
  // readTurn into a reader of any `.jsonl` the Hive can open. Dropped, not rejected: the rest of the hook (status, branch) still applies.
  function scopeTranscript(ptyId: string, payload: HookPayload): HookPayload {
    const worker = workerOf(ptyId);
    const task = worker && live ? taskOfWorker(live.state, worker) : undefined;
    const workspace = task !== undefined && live !== undefined ? taskWorkspace(live.runtime.config, task) : undefined;
    // a local session (#587) has no task: it runs in its workspace's checkout
    const activity = worker && live ? activityOfWorker(live.state, worker) : undefined;
    const local = task === undefined && activity?.kind === 'local' && live !== undefined ? workspaceByName(live.runtime.config, activity.workspace) : undefined;
    const machine = machineFor(activity ?? {}); // #161: the actor's transcript is checked against its own machine's home; a pty with no activity is the host's
    const agent = ranAgent(worker ?? {}); // #924: its own agent's runner; an unknown pty reads as LEGACY_RUN_AGENT and owns no transcript anyway
    // #929: the runner owns the path. A task worker's is pinned to the hook's own session id: a /clear gives a new one before the worker
    // learns it. A local session's is pinned to the worker's, never the checkout's other transcripts (#590), and to none before it is known
    const own = (task !== undefined && workspace !== undefined && activity !== undefined && isWorkerTranscript(machine, payload.transcript_path, workspace.path, activity, agent, payload.session_id)) // taskDir's folder (#444)
      || (local !== undefined && worker?.sessionId !== undefined && isTranscriptIn(machine, payload.transcript_path, local.path, agent, worker.sessionId));
    return payload.transcript_path === undefined || own ? payload : { ...payload, transcript_path: undefined };
  }

  // Reads the transcript only at a turn end, only for a worker this Hive spawned, and only the worker's own `.jsonl` (scopeTranscript): its
  // tokens and its session's /rename title come from the one read (#489).
  async function readTurn(ptyId: string, payload: HookPayload): Promise<TranscriptTurn | undefined> {
    if (!TURN_END_EVENTS.includes(payload.hook_event_name)) return undefined;
    const worker = workerOf(ptyId);
    if (!worker || worker.status === 'empty') return undefined;
    const activity = live ? activityOfWorker(live.state, worker) : undefined;
    const machine = machineFor(activity ?? {});
    if (!isTranscriptPath(payload.transcript_path, machine.paths)) return undefined;
    return runners[ranAgent(worker)].readTurn(machine, payload.transcript_path, wiring.usageSince(ptyId)).catch(() => undefined); // unreadable or over TRANSCRIPT_MAX_BYTES: the hook goes through without tokens or a title; usage from the open stage run's start (#742)
  }

  // Builds a Runtime for `config` on the port listen() bound (#466): hooks.json and every worker target the daemon actually listening.
  // `sources` are already resolved by the caller (saveSettings, bootHive): activate never resolves fields itself.
  async function activate(config: Config, sources: Map<string, Source>): Promise<Runtime> {
    if (boundPort === undefined) throw new Error('listen() precisa executar antes de configure()');
    const port = boundPort;
    const { hooksPath, promptsDir, protocol } = await writeHome(config, port);
    activating = config; // #621: the protocol render reads this config's values
    try {
      await writeMemoryProtocols(memory, config, log); // #797: each workspace's protocol files, its memory under the protocol, before any run reads them
    } finally {
      activating = undefined;
    }
    await workerLsp.write(config); // #803: each workspace's language-server plugin, before any run of the boot or the save loads it; a failure is logged, never the save's
    await pluginRender.write(config); // #316: each workspace's plugin folder, before any run of the boot or the save loads it; a failure is logged, never the save's
    for (const workspace of config.comb.workspaces) { // each workspace keeps its worktrees in <path>/.hive/ (#179)
      // #932: no call reaches another machine at boot; ensureWorktree excludes .hive/ there before its first worktree
      if (workspace.machine === LOCAL_MACHINE) await excludeFromGit(machines.local, workspace.path);
      else log.info(`workspace ${workspace.name}: on ${workspace.machine}, its checkout is read when a route asks`);
    }
    log.setLevel(config.logLevel); // the config being saved, on every save: Settings or a hand edit switches the level without a restart
    wiring.facts.setLevel(config.logLevel); // one switch for both files (#742)
    log.info(`config port=${port} sources=${config.comb.sources.map((b) => `${b.name}:${b.type}`).join(',') || 'none'} logLevel=${config.logLevel} stages=${describeStages(flatten(config.comb.flows).stages)}`);
    ptyRecords.retain(new Set([LOCAL_MACHINE, ...config.comb.workspaces.map(({ machine }) => machine)])); // #981
    return { config, sources, hooksPath, promptsDir, protocol, port };
  }

  async function configure(config: Config, sources: Map<string, Source>): Promise<void> {
    if (live) throw new Error('Hive já configurado: use reconfigure()');
    const runtime = await activate(config, sources);
    const saved = await loadState(home, workspaceScope(config));
    // #861: the saved stages first, so a stage a hand edit removed while the Hive was down is a deletion setStages places, never a stranded
    // task; a home with none saved takes the config's. #727: signals on the state before boot, which opens on onOpen
    const flow = saved.stages.length > 0 ? { flows: saved.flows, stages: saved.stages, transitions: saved.transitions } : { flows: config.comb.flows, ...flatten(config.comb.flows) };
    live = { runtime, state: withWorkspaces({ ...saved, ...flow, signals: config.signals }, config) };
    await installShims(config); // awaited, so no pty spawns before the shims exist; it never rejects
    await boot(saved);
    if (!isDeepStrictEqual(flow.flows, config.comb.flows)) await dispatch({ type: 'setStages', flows: config.comb.flows });
    if (!isDeepStrictEqual(saved.budget, config.budget)) await dispatch({ type: 'setBudget', budget: config.budget });
    if (!isDeepStrictEqual(saved.usageRules, config.usageRules)) await dispatch({ type: 'setUsageRules', usageRules: config.usageRules });
    if (!isDeepStrictEqual(saved.accounts, config.accounts)) await dispatch({ type: 'setAccounts', accounts: config.accounts }); // #957: a selection changed while the Hive was down clears the old account's windows
    pollInBackground(refreshPlanLimits);
  }

  async function reconfigure(config: Config, sources: Map<string, Source>, renames: Record<string, string>, stageRenames: Record<string, string>, moves: Record<string, string>): Promise<void> {
    if (!live) throw new Error('Hive não configurado: use configure()');
    const previous = live.runtime;
    const runtime = await activate(config, sources);
    live = { runtime, state: live.state };
    semaphores?.apply(config); // #798: a removed semaphore lets its line go, a new limit holds from now
    await installShims(config); // #800: a line removed takes its shim with it before the save answers
    // First (#278): every fill below, setSources and the poll see the tasks under the names the new runtime has
    replaced.set(previous, { renames, by: runtime }); // right before the state takes the new ids, with no await between them
    if (Object.keys(renames).length > 0) await dispatch({ type: 'renameSources', renames });
    if (Object.keys(stageRenames).length > 0) await dispatch({ type: 'renameStages', renames: stageRenames }); // #861: before setStages, so no renamed stage reads as deleted
    // #957: awaited before the fills below, so none reads the old account's windows. It fills only when it dropped them, and then can spawn
    if (!isDeepStrictEqual(live.state.accounts, config.accounts)) await dispatch({ type: 'setAccounts', accounts: config.accounts });
    // setStages, setBudget, setUsageRules and setWorkspaces run fill, whose effects (deleteActivity, sourceAction, spawn) can take a
    // while: POST /settings answers once the config is written and reduced, not after those effects settle (#476). renameSources,
    // setDeleteActivity, setApprovalMinutes, setRateLimitWait, setDefaultAgent and setSources emit no effects, so they stay awaited. queueSave only
    // serializes the config write and the reductions themselves, never the effects a reduction fires: those stay pinned to
    // the runtime live held when dispatch reduced them, so a later save's own runtime swap cannot redirect them (#476).
    // Before setStages: its fill can delete an activity under deleteActivity's choices, and records the default agent (#925) on the runs it starts
    if (!isDeepStrictEqual(live.state.deleteActivity, config.deleteActivity)) await dispatch({ type: 'setDeleteActivity', deleteActivity: config.deleteActivity });
    if (live.state.keepDeletedOut !== config.keepDeletedOut) await dispatch({ type: 'setKeepDeletedOut', keepDeletedOut: config.keepDeletedOut }); // #1392: no effects, like setDeleteActivity
    if (live.state.approvalMinutes !== config.approvalMinutes) await dispatch({ type: 'setApprovalMinutes', minutes: config.approvalMinutes });
    if (live.state.rateLimitWaitMinutes !== config.rateLimitWaitMinutes) await dispatch({ type: 'setRateLimitWait', minutes: config.rateLimitWaitMinutes }); // #805
    if (live.state.defaultAgent !== config.defaultAgent) await dispatch({ type: 'setDefaultAgent', agent: config.defaultAgent });
    // #368: before every other fill, so a budget or a rule this save loosens starts no agent in a stage that is about to go
    if (!isDeepStrictEqual(live.state.flows, config.comb.flows)) dispatchInBackground({ type: 'setStages', flows: config.comb.flows, ...(Object.keys(moves).length > 0 && { moves }) }); // #134, #564: they travel together
    if (!isDeepStrictEqual(live.state.budget, config.budget)) dispatchInBackground({ type: 'setBudget', budget: config.budget });
    if (!isDeepStrictEqual(live.state.usageRules, config.usageRules)) {
      dispatchInBackground({ type: 'setUsageRules', usageRules: config.usageRules });
    }
    if (!isDeepStrictEqual(live.state.signals, config.signals)) dispatchInBackground({ type: 'setSignals', signals: config.signals }); // #727: it fills, like setUsageRules
    // After the fills: a shorter window can end an idle worker, and the shutdown it allows must not come before the work this save lets in
    if (live.state.shutdownIdleMinutes !== config.shutdownIdleMinutes) await dispatch({ type: 'setShutdownIdle', minutes: config.shutdownIdleMinutes });
    await dispatch({ type: 'setSources', sources: config.comb.sources.map((b) => b.name) }); // every save (#180): a removed source's tasks go missing at the next poll
    dispatchInBackground({ type: 'setWorkspaces', ...workspaceScope(config) }); // every save (#179): a new default or workspace can place a waiting task
    pollInBackground();
  }

  function requireLive(res: Response): Live | undefined {
    if (!live) res.status(HTTP_CONFLICT).json({ error: NOT_CONFIGURED_MESSAGE });
    return live;
  }

  const app = express();
  const designFrames = createDesignFrameTokens(); // #108: one store per boot, written by the mint and read by the frame route

  // Rejects DNS-rebinding / cross-origin requests that don't target this exact bound
  // address: hooks and the UI always call http://127.0.0.1:<port> or localhost:<port>.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const port = boundPort;
    if (port === undefined || !allowedHosts(port).includes(req.headers.host ?? '')) { // the same list the pty socket checks (#407)
      res.status(HTTP_FORBIDDEN).json({ error: FORBIDDEN_HOST_MESSAGE });
      return;
    }
    next();
  });
  // #108: between the Host check and the secret. The sandboxed frame presents no credential: its URL's token is the capability, and the
  // route never reads the port's cookie
  registerDesignFrameRoute(app, { tokens: designFrames, log, machineFor });
  // #955: beside the design frame, before the secret: the sandboxed frame presents no credential, and the webapp holds no user data
  registerDrawioRoute(app, { root: deps.drawioRoot ?? DRAWIO_ROOT });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const port = boundPort ?? 0; // the Host check above refused every request before listen bound the port
    // The Host check stops a web page, not a process: anything that reaches 127.0.0.1 knows the header names, another account's process
    // included. Only this boot's secret opens the daemon (#467): hive.secret (0600), a worker's env, the viewer's cookie. The log line
    // names the request, never the value presented.
    if (!matchesSecret(deps.secret, presentedSecret(req, port))) {
      log.debug(`refused without the secret: ${req.method} ${req.path}`);
      res.status(HTTP_FORBIDDEN).json({ error: FORBIDDEN_SECRET_MESSAGE });
      return;
    }
    // Neither check stops a page on another port of 127.0.0.1: the browser sends it the viewer's cookie too (same site). Dashboard routes
    // need a header only the UI sends; a form cannot set one, and a cross-origin fetch that does hits a preflight the server never
    // answers. Hook routes are exempt: a worker's curl never sends it.
    if (WRITE_METHODS.includes(req.method) && !req.path.startsWith(HOOKS_PREFIX) && req.header(UI_HEADER) === undefined) {
      res.status(HTTP_FORBIDDEN).json({ error: FORBIDDEN_ORIGIN_MESSAGE });
      return;
    }
    next();
  });
  if (deps.runMode) registerRunMode(app, deps.runMode); // #475: after the gate (both callers authenticated), before the parser (a frozen refusal reads no body)
  app.use(wiring.httpRecords(() => live?.state)); // #742: after the gate, so a refusal there stays its debug line, not a flood of http.error
  // After the gate: a request refused above is never parsed (#467)
  app.use(express.json({ limit: '2mb' }));
  app.use(EDITOR_FILE_ROUTE, editorBodyTooLarge); // #717: a save over the parser's limit answers the editor's own 413, not Express's page

  // Answers only after its own dispatch: the worker's hook blocks until curl returns, so a PR seen on PostToolUse is applied before the
  // worker goes on. Empty 204 = no decision; the one exception is a Stop whose dispatch decided to continue in place: 200 with the JSON, or one held for approval (#268).
  app.post('/hooks/event', async (req: Request, res: Response) => {
    const ptyId = req.header('x-hive-pty');
    const body = req.body as HookPayload | undefined;
    // #928: the worker's own agent's runner makes its hook the reducer's before anything reads it; an unknown pty reads as
    // LEGACY_RUN_AGENT (Claude), whose payload goes through unchanged
    const agent = ranAgent((ptyId === undefined ? undefined : workerOf(ptyId)) ?? {});
    // only a string event is a hook: a forged object name would throw in a template literal down the line, so it reads as no event name
    const event = typeof body?.hook_event_name === 'string' && body.hook_event_name !== '' ? body.hook_event_name : undefined;
    const raw = ptyId && event && body ? runners[agent].hookPayload(body) : undefined;
    if (ptyId && event && raw === undefined) { // dropped by the runner: a subagent's hook, Codex's SessionEnd
      log.debug(`hook ignored: ${agent} ${event}`);
      res.status(HTTP_NO_CONTENT).end();
      return;
    }
    const payload = ptyId && raw ? scopeTranscript(ptyId, raw) : undefined;
    // Computed once against the worker as it stands: a subagent/teammate Stop, StopFailure or SessionEnd must not read the transcript, same as the reducer ignores it (#24, #805)
    const isChild = ptyId !== undefined && payload !== undefined && isChildSession(workerOf(ptyId), payload);
    let effects: Effect[] = [];
    if (ptyId && payload) {
      const branch = payload.hook_event_name === 'SessionStart' && payload.cwd ? await resolveBranch(ptyId, payload.cwd) : undefined;
      const turn = isChild ? undefined : await readTurn(ptyId, payload);
      if (!isChild) wiring.beforeHook(live?.state, ptyId, payload, turn?.usage); // #742: the human signals read the worker before this hook moves it
      effects = await dispatch({ type: 'hook', ptyId, payload, branch, tokens: turn?.tokens, title: turn?.title, gitlabHosts: live?.runtime.config.gitlabHosts ?? [] }); // #1052: setup mode has no list, gitlab.com still counts
    } else {
      log.debug(`hook ignored: ${ptyId ? 'no event name' : 'no pty id'}`);
    }
    // The Stop's answer: a continue of its own dispatch, or an answer the user gave meanwhile, goes out now; a hold waits for the user (#268)
    const hold = effects.find((e): e is Extract<Effect, { type: 'hold' }> => e.type === 'hold' && e.ptyId === ptyId);
    const continues = effects.some((e) => e.type === 'continue' && e.ptyId === ptyId);
    if (ptyId !== undefined && (hold || continues)) held.settle(ptyId, res, hold?.until);
    else res.status(HTTP_NO_CONTENT).end();
  });

  // The worker's command line ends with a curl here. Unknown to the pool (started by a previous Hive): free the worker ourselves.
  app.post('/hooks/exit', async (req: Request, res: Response) => {
    res.sendStatus(200);
    const ptyId = req.header('x-hive-pty');
    if (!ptyId || pool.exit(ptyId)) return;
    // #876: a captured run (a worker in a terminal), read before the exit frees it; a spawned run's dir is launchInternalPty's
    const captured = workerOf(ptyId)?.terminalId !== undefined;
    await dispatch(await exitEvent(live, ptyId, machineFor));
    if (captured) await dropCapturedTmp(ptyId);
  });

  // The worker's status line posts its whole JSON here; only `rate_limits` is kept, and the reply is the line the worker's tab shows.
  app.post('/hooks/status', async (req: Request, res: Response) => {
    res.type('text/plain');
    const ptyId = req.header('x-hive-pty');
    // #924: the reporting worker's agent reads its own status line; an unknown pty reads as LEGACY_RUN_AGENT, and the reducer ignores its reading
    const agent = ranAgent((ptyId === undefined ? undefined : workerOf(ptyId)) ?? {});
    const rateLimits = runners[agent].statusLimits(req.body, Date.now());
    if (!ptyId || !rateLimits) {
      res.send('');
      return;
    }
    res.send(formatRateLimits(rateLimits, effectiveLanguage())); // from the payload, not the State: an unknown worker gets the line and the reducer ignores it
    const account = reportedAccount(runAccounts, ptyId, agent); // #953: the account its run started on, never the one selected now
    await dispatch({ type: 'rateLimits', agent, ptyId, rateLimits, ...(account === undefined ? {} : { account }) }); // #929: the worker's agent's reading
  });
  // #1262: a document's copy on the task's item; read at call time, as the tools' state and sources are
  const copyDocument = documentCopier({ live: () => (live ? { state: live.state, config: live.runtime.config, sources: live.runtime.sources } : undefined), dispatch, retryOf, log });
  let preloadPr = deps.preloadPr; // #497: bound after the PR routes, which own the changes' reader
  // The worker's tools (#99): hive_done, hive_pr, hive_ask, hive_create_task, hive_stop (#314) and its block (#294, the blockers route's own write), hive_reply (#591). State and sources are read at call time: a POST /settings may replace them.
  mountMcp(app, { machineFor, copyDocument: (id, kind) => void copyDocument(id, kind), live: () => (live ? { state: live.state, config: live.runtime.config, sources: live.runtime.sources } : undefined), poll, dispatch, canClose: (itemId) => live !== undefined && canCloseTask(live.state, live.runtime.config.comb.sources, itemId),
    relate: (itemId, change) => relateItem({ dispatch, latest: () => live?.state, log, reportRetry }, live, itemId, change), canRelate: (itemId) => live !== undefined && canRelateItem(live, itemId),
    reviews, notifyReview, localReviews, notifyLocalReview, facts: wiring.facts, memory, preloadPr: (url) => preloadPr?.(url) ?? Promise.resolve(),
    proposals, hiveVariables,
    benchmark: drafter({ dispatch, home, pluginSource: shippedPlugin, exec, log, version: benchVersion, now: () => new Date(), queue: benchQueue,
      live: () => (live ? { config: live.runtime.config, experiments: live.state.benchmark.experiments } : undefined) }) }); // #478: the benchmark tools' drafter; #344: a local session's hive_reply

  app.get('/events', (req: Request, res: Response) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(eventsPayload())}\n\n`);
    clients.add(res);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), SSE_HEARTBEAT_MS);
    req.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
  });

  app.get('/settings', (_req: Request, res: Response) => {
    const language = effectiveLanguage();
    const proposal = deps.proposedWorkspace === undefined ? {} : { proposedWorkspace: deps.proposedWorkspace };
    const info: SettingsInfo = live
      ? { configured: true, home, config: live.runtime.config, language, agents: detected.agents(), tools: detected.tools() }
      : { configured: false, home, ...deps.setupFallback, ...proposal, language, agents: detected.agents(), tools: detected.tools() };
    res.json(info);
  });

  app.get('/settings/projects', async (req: Request, res: Response) => {
    const owner = req.query.owner;
    if (typeof owner !== 'string' || owner === '') {
      res.status(HTTP_BAD_REQUEST).json({ error: 'owner obrigatório' });
      return;
    }
    try {
      res.json(await listProjects(owner, settingsGql(authFromQuery(req.query).github)));
    } catch (err) {
      res.status(HTTP_BAD_GATEWAY).json({ error: errorMessage(err) });
    }
  });

  const jiraDeps: JiraRouteDeps = { log, env: deps.credentialsEnv }; // #817, #821: one set of deps for every Jira settings route
  const clickupDeps: ClickupRouteDeps = { log, env: deps.credentialsEnv }; // #1243, #1248: the same, for every ClickUp settings route
  app.get('/settings/source-columns', async (req: Request, res: Response) => {
    if (req.query.type === 'jira') return jiraColumns(req, res, jiraDeps); // #821: github, or no type, runs today's path below
    if (req.query.type === 'clickup') return clickupColumns(req, res, clickupDeps); // #1248
    let spec: SourceSpec;
    try {
      // only the source and the transport matter here; the name cites no source column
      spec = {
        auth: authFromQuery(req.query), source: { ...parseSource(sourceFromQuery(req.query), 'source', ['setup']), name: 'setup', qualifyId: false }, stages: [], transitions: [],
      };
    } catch (err) {
      res.status(HTTP_BAD_REQUEST).json({ error: errorMessage(err) });
      return;
    }
    try {
      res.json(await sourceFactory(spec).settingsOptions());
    } catch (err) {
      res.status(HTTP_BAD_GATEWAY).json({ error: errorMessage(err) });
    }
  });

  // #245: a source's filter options, which the form asks together with its columns: GitHub's below, Jira's for type=jira (#821). The number rides as text and must be one.
  app.get('/settings/filter-options', async (req: Request, res: Response) => {
    if (req.query.type === 'jira') return jiraFilterOptions(req, res, jiraDeps); // #821: github, or no type (today's callers), runs the path below
    if (req.query.type === 'clickup') return clickupFilterOptions(req, res, clickupDeps); // #1248
    const { owner, number } = req.query;
    if (typeof owner !== 'string' || owner === '' || typeof number !== 'string' || !/^\d+$/.test(number)) {
      res.status(HTTP_BAD_REQUEST).json({ error: 'owner e number obrigatórios' });
      return;
    }
    try {
      res.json(await listFilterOptions(owner, Number(number), settingsGql(authFromQuery(req.query).github), itemStore)); // #282: the stored listing when there is one
    } catch (err) {
      res.status(HTTP_BAD_GATEWAY).json({ error: errorMessage(err) });
    }
  });

  // Answers the code immediately; the polling outlives the request, because the browser cannot hold a 15-minute fetch open.
  app.post('/settings/github/login', async (_req: Request, res: Response) => {
    let device: Awaited<ReturnType<typeof requestDeviceCode>>;
    try {
      device = await requestDeviceCode(deps.githubLogin);
    } catch (err) {
      // A failed start must leave whatever flow was already running alone: aborting before this point would let a
      // still-pending flow's own "cancelled" rejection pass the identity guard below and overwrite its pending code.
      res.status(HTTP_BAD_GATEWAY).json({ error: errorMessage(err) });
      return;
    }
    const controller = new AbortController();
    const flow: typeof githubFlow = {
      pending: { userCode: device.userCode, verificationUri: device.verificationUri, expiresIn: device.expiresIn },
      controller,
    };
    githubFlow?.controller.abort(); // only now, once this flow can actually replace it, does the old one lose its worker
    githubFlow = flow;
    void awaitDeviceLogin(device, { ...deps.githubLogin, signal: controller.signal }).then(
      (login) => { if (githubFlow === flow) githubFlow = { login, controller }; },
      (err: Error) => { if (githubFlow === flow) githubFlow = { error: err.message, controller }; },
    );
    log.info('github login started');
    res.json({ userCode: device.userCode, verificationUri: device.verificationUri, expiresIn: device.expiresIn });
  });

  // What the settings screen polls every 2 s while a flow is pending. The token is never part of the answer.
  app.get('/settings/github/auth', async (_req: Request, res: Response) => {
    const login = await account.selected.login().catch(() => ''); // #959: the resolver's login; a failed selection is not connected
    const status: GithubAuthStatus = {
      connected: login !== '',
      ...(login !== '' ? { login } : {}),
      ...(githubFlow?.pending ? { pending: { userCode: githubFlow.pending.userCode, verificationUri: githubFlow.pending.verificationUri } } : {}),
      ...(githubFlow?.error ? { error: githubFlow.error } : {}),
    };
    res.json(status);
  });
  registerJiraRoutes(app, jiraDeps); // #817: next to the GitHub login, outside requireLive: the first Jira source is created in setup mode
  registerJiraSettingsRoutes(app, jiraDeps); // #821: the same, for what the form reads before the source is saved
  registerClickupRoutes(app, clickupDeps); // #1243: beside Jira's, outside requireLive for the same reason
  registerClickupSettingsRoutes(app, clickupDeps); // #1248: the same, for what the form reads before the source is saved
  // #955: outside requireLive, next to Jira's: Settings shows the card in setup mode too. A remove waits on the save chain
  registerClaudeAccountRoutes(app, { add: claudeAdd, credentialsEnv: deps.credentialsEnv, savedAccounts: () => live?.runtime.config.accounts, queueSave, log });
  // #1048: beside Claude's, outside requireLive for the same reason; the GitLab hosts are the saved config's, none before the first save
  registerGitlabAccountRoutes(app, { gitlabHosts: () => live?.runtime.config.gitlabHosts ?? [], credentialsEnv: deps.credentialsEnv, log });

  // Serializes saves: two concurrent POST /settings would race on hive.config.json.tmp and
  // into configure()/reconfigure(). Chaining queues them in arrival order; each request
  // awaits its own link, and the chain never rejects because saveSettings answers every error.
  // POST /trusted-domains (#404) and PUT /workspaces/:name/memory/cap (#115) queue on the same chain: one writer of the file.
  function queueSave(save: () => Promise<void>): Promise<void> {
    settingsChain = settingsChain.then(save, save);
    return settingsChain;
  }

  app.post('/settings', (req: Request, res: Response) => queueSave(() => saveSettings((req.body ?? {}) as Partial<SettingsBody>, res)));
  // #959, #960: the logins' list, remove and add, outside requireLive; a remove queues behind a save that may be selecting the login
  registerGithubAccountRoutes(app, { account, accounts: () => live?.runtime.config.accounts, log, env: deps.githubLogin?.env, queueSave, add: githubAdd });

  const refuseSave = (res: Response, refusal: Refusal): void => {
    res.status(refusal.status).json({ error: refusal.message, code: refusal.code, machine: refusal.machine, reason: refusal.reason }); // #932: an unavailable machine's id and why; absent fields drop out
  };

  // #1326: each workspace's machine and stored path from its folder, before the parse: the boot shares the parser and never runs wsl.exe
  async function placed(body: Partial<SettingsBody>): ReturnType<typeof placeWorkspaces> {
    const saved = await loadConfigIfPresent(home).catch(() => undefined); // the file, as configFrom reads it: a broken one is no saved config
    return placeWorkspaces(body, {
      platform: process.platform, saved: saved?.comb.workspaces, facts: () => wslHost({ platform: process.platform, wsl: wslDeps }), machineFor, language: effectiveLanguage(),
    });
  }

  async function saveSettings(body: Partial<SettingsBody>, res: Response, afterSave?: () => Promise<void>): Promise<void> {
    let config: Config;
    try {
      const answer = await placed(body);
      if ('refusal' in answer) return refuseSave(res, answer.refusal);
      config = await configFrom(home, answer.body);
    } catch (err) {
      res.status(HTTP_BAD_REQUEST).json({ error: errorMessage(err) });
      return;
    }
    const current = live && { config: live.runtime.config, state: live.state };
    const refusal = (await workspacesRefusal(config, machineFor, current)) ?? (await nestedRefusal(config, machineFor, current?.config)) ?? (await forkRefusal(config, machineFor, current?.config)) ?? setupRefusal(config, machineFor) ?? renamesRefusal(body.renames, config, current) ?? hiveSourceRefusal(config, current?.state, config.language ?? effectiveLanguage()) ?? strandedRefusal(config, current?.state, movedStages(body.stageRenames), body.stageMoves) ?? (await accountsRefusal(body.accounts, deps.credentialsEnv, current?.config.accounts)); // all before any write (#278, #299, #653, #1045, #565, #952, #964); #932: each workspace on its machine
    if (refusal) return refuseSave(res, refusal);
    // An entry whose baked-in parts match the live runtime's keeps its instance, so a write already in flight keeps its chain (#180: per source).
    const sources = createSources(config, (spec) => sourceFactory(spec, itemStore), live && { config: live.runtime.config, sources: live.runtime.sources });
    // #959: the check below reads as the login the save selects; any failure after this puts the previous selection back
    const switched = switchSelection(account, selectionOf(config));
    try {
      await resolveSources(sources); // validates every source against the real one before the config is written; the message names the source
    } catch (err) {
      switched.undo();
      res.status(HTTP_BAD_REQUEST).json({ error: errorMessage(err) });
      return;
    }
    try {
      await writeConfigFile(home, config);
      log.info('settings saved');
      await (live ? reconfigure(config, sources, body.renames ?? {}, movedStages(body.stageRenames), body.stageMoves ?? {}) : configure(config, sources)); // a first setup has no tasks to carry (#278)
    } catch (err) {
      switched.undo();
      res.status(HTTP_SERVER_ERROR).json({ error: errorMessage(err) });
      return;
    }
    await retainProposals(config, body.workspaceRenames); // #1405: a removed or renamed workspace's proposal goes with its name
    if (switched.changed) readLoop?.kick(); // #959: rows are the login's: the new one's board fills now, not a round later
    try {
      await afterSave?.(); // #333: a server's stored value follows its rename or removal before the answer
    } catch (err) {
      log.error(`settings saved, but the stored MCP value could not be updated: ${err instanceof Error ? err.constructor.name : typeof err}`); // never the message: it may carry the path or the value
      res.status(HTTP_SERVER_ERROR).json({ error: AFTER_SAVE_MESSAGE });
      return;
    }
    const result: SettingsResult = { ok: true };
    res.json(result);
  }

  app.post('/config', async (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    const max = (req.body as { maxConcurrent?: unknown }).maxConcurrent;
    if (!Number.isInteger(max) || (max as number) < 0 || (max as number) > MAX_CONCURRENT_MAX) {
      res.status(HTTP_BAD_REQUEST).json({ error: `maxConcurrent must be an integer from 0 to ${MAX_CONCURRENT_MAX}` });
      return;
    }
    await dispatch({ type: 'setMax', max: max as number });
    res.json({ ok: true });
  });

  app.post('/signal', async (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    const signal = (req.body as { signal?: unknown }).signal;
    if (!SIGNALS.includes(signal as Signal)) {
      res.status(HTTP_BAD_REQUEST).json({ error: SIGNAL_MESSAGE });
      return;
    }
    await dispatch({ type: 'setSignal', signal: signal as Signal });
    res.json({ ok: true });
  });

  // The main window's power toggle (#233): shut down when done. The reducer caps the signal, closes a worker waiting past the window, and emits
  // the shutdown once no worker is left.
  app.post('/shutdown', async (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    const armed = (req.body as { armed?: unknown }).armed;
    if (typeof armed !== 'boolean') {
      res.status(HTTP_BAD_REQUEST).json({ error: ARMED_MESSAGE });
      return;
    }
    await dispatch({ type: 'setShutdown', armed });
    res.json({ ok: true });
  });

  // The footer's keep awake (#226): one click on or off, no confirm. dispatch syncs the holder from the state.
  app.post('/keep-awake', async (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    const on = (req.body as { on?: unknown }).on;
    if (typeof on !== 'boolean') {
      res.status(HTTP_BAD_REQUEST).json({ error: ON_MESSAGE });
      return;
    }
    await dispatch({ type: 'setKeepAwake', on });
    res.json({ ok: true });
  });

  // POST /rules/disable and /rules/enable (#297): the strip's desligar and religar, behind the same host / origin middleware
  registerRuleRoutes(app, { requireLive, dispatch });

  // POST /trusted-domains (#404): the terminal link dialog's "always trust", saved through the same chain and saveSettings as POST /settings
  registerTrustedDomainRoutes(app, { requireLive, queueSave, saveSettings });
  // The MCP routes (#333): the tool switches and the external servers through the settings chain, their header values in credentials.json
  const mcpCredentials = { read: () => readCredentials(deps.credentialsEnv), write: (next: Credentials) => writeCredentials(next, deps.credentialsEnv) };
  registerMcpRoutes(app, { requireLive, queueSave, saveSettings, credentials: mcpCredentials, probe: cachedProbe(deps.probeMcp ?? ((server) => probeServer(server, { timeoutMs: PROBE_TIMEOUT_MS, cwd: home, log }))) });

  // GET /view-state and POST /view-state/:key (#484): the dashboard's layout in the home, so a new port keeps it; loaded once, here
  registerViewStateRoutes(app, { store: createViewStore(home, readViewState(home)), log });
  // GET /dev-tools and POST /dev-tools/open (#937): the permission the tour, its tip and Settings › app ask for
  registerDevToolsRoutes(app, { devTools: deps.devTools, log });
  registerTelemetryRoutes(app, { telemetry, log }); // #761: outside requireLive, as the tour asks in setup mode too
  registerHealthRoute(app, { sampler }); // #975: outside requireLive, as the machine's health needs no config
  registerHealthProcessesRoute(app, { sampler }); // #978
  registerHealthWorktreesRoute(app, { requireLive, worktreesSize }); // #982
  // The plugins view's items (#315): the catalogue and the custom store under <home>/custom/. onChange is #316's per-workspace render, a no-op until it lands
  const customStore = createCustomStore({ home, pluginSource: shippedPlugin, workspaces: () => live?.runtime.config.comb.workspaces ?? [], onChange: (workspaces) => { if (live) void pluginRender.write(live.runtime.config, workspaces); }, log });
  registerPluginRoutes(app, { requireLive, store: customStore, home, pluginSource: shippedPlugin, hive: hiveVariables, log });
  // #621: a workspace's variable values, saved one at a time from the plugins view on the POST /settings chain; only that workspace's plugin and protocol files re-render
  // One writer of hive.config.json for the routes that save one key at a time (#621, #1262): the file, then the live config
  const saveConfig = async (config: Config): Promise<void> => {
    await writeConfigFile(home, config);
    if (!live) return;
    live = { ...live, runtime: { ...live.runtime, config } };
    pollInBackground(); // the swap makes a poll in flight stale, which drops its work: this one does it again, as POST /settings does
  };
  registerVariableRoutes(app, { requireLive, queueSave, log, plugin: pluginRender, memory, saveConfig, home, pluginSource: shippedPlugin, hive: hiveVariables, passages });
  registerDocumentRoutes(app, { requireLive, queueSave, log, saveConfig, copy: copyDocument, dispatch });
  // POST /workspaces/:name/proposal/ask (#1407): the session that reads the repository and proposes the workspace's settings
  registerProposalAskRoute(app, { requireLive, latest: () => live?.state, dispatch, started: pool.started, language: effectiveLanguage, machineFor, proposals, log });
  // #1408: the proposals' reads, and the user's apply and discard. An apply runs what a Settings save runs after its checks; no item touches a
  // source, an account or a workspace's name, so the live sources stay and nothing is resolved, switched or renamed
  registerProposalRoutes(app, {
    requireLive, queueSave, proposals, machineFor, isStopped, hive: hiveVariables, log,
    writeConfig: async (config) => { await writeConfigFile(home, config); log.info('settings saved'); },
    activate: async (config) => { if (live) await reconfigure(config, live.runtime.sources, {}, {}, {}); },
  });
  // The benchmark's experiments (#459): the one mount; every later benchmark route file registers from registerBenchmarkRoutes
  const benchRuns = registerBenchmarkRoutes(app, { requireLive, getLive: () => live, dispatch, home, pluginSource: shippedPlugin, exec, ghEnv, gitlabAccess: gitlabAccessOf, log, evaluator: benchEvaluator, runner: benchRunner, version: benchVersion, queue: benchQueue, now: () => new Date(), session: { dispatch, started: pool.started, language: effectiveLanguage, plugin: pluginRender } });
  // Ask the agent (#330): a headless run over an item's open file, answering a proposal; nothing is written. #1333: on the machine that has the agent, asked at each request
  registerAssistRoutes(app, { requireLive, hive: hiveVariables, home, pluginSource: shippedPlugin, log, pick: pickMachine, language: effectiveLanguage, accountDeps: accountDepsOn });
  // The template reviewer (#328): a headless run of hive:template-reviewer over an item's open file, answering its annotations; nothing is written
  registerTemplateReviewRoutes(app, { requireLive, hive: hiveVariables, home, pluginSource: shippedPlugin, log, pick: pickMachine, language: effectiveLanguage, accountDeps: accountDepsOn });
  // The memory dialog's routes (#797): GET/POST /workspaces/:name/memory, GET …/stats, PUT/DELETE …/:id, saved at once; PUT …/cap (#115) on
  // the same chain and saveSettings as POST /settings
  registerMemoryRoutes(app, { requireLive, memory, facts: wiring.facts, log, home, queueSave, saveSettings });
  // The protocol routes (#336): blocks, passages and a workspace's render; a passage write rewrites the protocol files on the settings chain
  registerProtocolRoutes(app, { requireLive, hive: hiveVariables, queueSave, passages, memory, protocolFor, log });

  // create, start, bases, close, session, session exit, delete-activity, move, reset-order, auto, worktree, open, move-to, open-ref, files: same host/origin middleware ordering, registered here
  // The page attaches a run POST /open started at once (#249): the answer waits for its pty to exist.
  const taskDeps = { treeWatch, exec, log, reportRetry, startReads, requireLive, dispatch, poll, latest: () => live?.state, started: pool.started, language: effectiveLanguage, reviews, notifyReview, ptys, consoleStore, facts: wiring.facts, plugin: pluginRender, machineFor, isStopped, gitlabAccess: gitlabAccessOf };
  // GET /worktrees, GET /activities/worktrees and POST /worktrees/:workspace/:slug/remove (#181): the Settings tab's worktrees, behind the same
  // host/origin middleware; before every /activities/:id/* route (#629), so `worktrees` is never read as an activity id
  registerWorktreeRoutes(app, { log, language: effectiveLanguage, requireLive, ptys, consoleStore, dispatch, facts: wiring.facts, machineFor });
  registerHoldingsRoute(app, { machineFor, log, requireLive, gitlabHosts: () => live?.runtime.config.gitlabHosts ?? [], gitlabAccess: gitlabAccessOf }); // GET /workspaces/:name/holdings (#750): what a workspace still holds, for its removal dialog; #1053: a merged MR through its host's account
  registerTaskRoutes(app, taskDeps);
  registerTimelineRoute(app, { usage: deps.usage, log }); // GET /tasks/:id/timeline (#960): from usage.sqlite by item id; 503 with no store
  registerDesignFrameMint(app, { requireLive, tokens: designFrames, exec, machineFor }); // GET /activities/:id/design-frame (#108): behind the gate, like the editor's file routes
  // The review's conversations (#591): delivered into a session's pty, or into one openSession starts for them. A pty whose fd closed since
  // throws (EBADF, as the input effect meets it): that delivery failed, the others go on.
  const write = (ptyId: string, data: string): boolean => {
    try { return ptys.write(ptyId, data); } catch { return false; }
  };
  const deliverDeps = { state: () => live?.state, dispatch, started: pool.started, write };
  const deliverReview = deps.deliverReview ?? createDeliver(deliverDeps);
  registerReviewThreadRoutes(app, { requireLive, reviews, notifyReview, log, deliver: deliverReview });
  // A workspace's local review (#344): the same routes under /workspaces/:name, delivered to its local sessions in the main checkout
  registerLocalReviewRoutes(app, { requireLive, log, localReviews, notifyLocalReview, deliverLocal: deps.deliverLocalReview ?? createDeliverLocal(deliverDeps) });
  registerOpenRoute(app, taskDeps); // POST /tasks/:id/open and /activities/:id/open, whose first worktree setup runs in the console (#351)
  registerResolveRoute(app, { requireLive, log, deliver: deliverReview }); // POST /tasks/:id/resolve (#379): the merge-from-base prompt into a live session, through #591's deliver
  registerLaunchOptionsRoute(app, { ...taskDeps, codexModels }); // GET /launch-options: the new session dialog's lists (#257)
  // POST /ptys/:id/stop and POST /crash/dismiss (#283, #570): behind the same host / origin middleware
  registerRunRoutes(app, taskDeps);
  registerTerminalRoutes(app, { requireLive, live: () => live, running: pool.has, dispatch, started: pool.started, secret: deps.secret, home, recordStart: spawner.recordStart, lspDir: workerLsp.dir, plugin: pluginRender, externalMcp, machineFor, language: effectiveLanguage, dropRunTmp: dropCapturedTmp, recordCapture: ptyRecorder.captured, accountEnv: accountSeam, runAccounts }); // wake, forget (#696); the shim's register under /hooks/
  registerSemaphoreRoutes(app, { state: () => live?.state, semaphores: () => semaphores }); // #798: the shim's acquire and release under /hooks/, run now under /api/
  registerApprovalRoutes(app, { requireLive, dispatch, approvals }); // POST /activities/:id/approve, /feedback, /approval/extend (#268); GET …/approval/merge (#1240)
  registerDecompositionRoutes(app, { requireLive, dispatch, approvals, latest: () => live?.state, githubOn, log, machineFor, gitlabAccess: gitlabAccessOf, docsStayLocal: (name) => name !== undefined && docsStayLocal(renderOf(name)) }); // GET and POST /activities/:id/decomposition (#865): read the tree, write it with the Hive's own login as #757's writes; a transient failure's words go to hive.log (#702); latest: the hive write checks each step (#783); #1053: a checkout on GitLab through its host's account
  registerConsoleRoutes(app, { requireLive, consoleStore, commandRuns }); // GET /console and /console/:id (#353), GET /command-runs (#971)
  // Settings › editor's installs and the syntax packages' files (#780), on this computer or in a distro (#1346); a server's processes on that machine stop before its folder goes (#1347)
  const stopServer: LspHost['stopServer'] = (id, machine) => lsp.stopServer(id, machine);
  const editors = createEditorMachines({
    local: { home, refusal: (target) => installRefusal(localMachine, target, effectiveLanguage(), { platform: process.platform, env: process.env }) }, stopServer,
    machines, check: (machine) => distroRefusal({ platform: process.platform, wsl: wslDeps, language: effectiveLanguage, stateOf: nodes.stateOf }, machine), onState: notifyEditorInstall,
  });
  registerEditorInstallRoutes(app, { home, editors, stopServer });

  app.post('/sources/refresh', async (_req: Request, res: Response) => {
    if (!requireLive(res)) return;
    await poll();
    res.json({ ok: true });
  });
  registerBlockerRoutes(app, {
    requireLive, dispatch, latest: () => live?.state, log, reportRetry,
    blockingLinkTypes: (name) => blockingTypesOf(live?.runtime.config.comb.sources ?? [], name),
  }); // POST /sources/:name/items/:itemId/blockers (#56): a hive task's relation by blockerSet, a source's through its relate, then itemRead; GET /sources/:name/link-types (#828); POST …/relations (#829)
  // #180: the read model's sync over the repositories the Hive lists, as the login auth.github names, read per round so a Settings change
  // takes the next one. No auth (no GitHub source): cli, the transport the repository routes already read with
  const readAccess = deps.readAccess ?? (() => accessFor(live?.runtime.config.auth?.github ?? 'cli', { ghToken, log }));
  const readLoop = deps.readLoop ?? (deps.readModel && createReadModelLoop({
    db: deps.readModel, log, notify: notifyReadModel, access: readAccess, reportRetry,
    repositories: async () => (live ? githubRefs(await listRepositories(live.runtime.config, live.state, machineFor)) : []), // #1045: GitHub's round reads GitHub's refs only
    // #1055: the rest are on a GitLab host, since listRepositories lists only refs of a host kind. ponytail: the list is read twice per round
    gitlabRepositories: async () => (live ? (await listRepositories(live.runtime.config, live.state, machineFor)).filter((ref) => ref.host !== GITHUB_HOST) : []),
    jiraSources: async () => (live ? jiraRoundSources(live.runtime.config.comb.sources, live.state.syncs) : []), // #824: per round, so a Settings save takes the next one
    clickupSources: async () => (live ? clickupRoundSources(live.runtime.config.comb.sources, live.state.syncs) : []), // #1251: per round too
  }));
  // #190: what a Settings save's GitHub adapters store their items in: the daemon's model, under the login the read sync reads with
  // #567: after the loop, whose refetch reads an issue the Project no longer holds
  const itemStore: ItemStore | undefined = deps.readModel && readLoop && {
    db: deps.readModel, source: async () => (await readAccess())?.source, notify: notifyReadModel, refetch: readLoop.refetch,
  };
  registerProjectRoutes(app, { requireLive, dispatch, log, reportRetry, ...(readLoop === undefined ? {} : { refreshOptions: readLoop.refreshOptions }) }); // GET /sources/:name/project, POST …/project/status and an item's fields (#756, #686), GET /sources/:name/create-options (#768): a write dispatches itemRead, no poll; ?fresh=1 refreshes the options through the loop (#282)
  // #181: the reads answer from the model, as the login the sync reads with (ponytail: a stat of gh's hosts.yml per read in cli mode); the writes
  // go to GitHub with the Hive's own login (#757), and their answer is upserted and named by the sync's own readModel event (#183). #1055: a
  // GitLab ref reads its host's stored account
  const readSource = async (ref: Pick<RepoRef, 'host'>): Promise<string | undefined> =>
    (ref.host === GITHUB_HOST ? (await readAccess())?.source : gitlabSourceOf(ref.host));
  const repoModel = deps.readModel === undefined || readLoop === undefined ? {} : {
    readModel: { db: deps.readModel, source: readSource, refetch: readLoop.refetch, refetchGitlab: readLoop.refetchGitlab, notify: notifyReadModel },
  };
  registerRepoRoutes(app, { requireLive, machineFor, githubOn, poll, log, ...repoModel });
  // The PR page (#592, #758): its read and review file, then its writes to GitHub; its reads answer from the read model and its writes upsert
  // their answer (#187), so it registers after the read loop
  mergeModel = repoModel.readModel;
  const prDeps = { requireLive, dispatch, approvals, log, prReviews, notifyPrReview, github: githubFor, gitlab: gitlabAccessOf, ...repoModel, machineFor };
  const changesReader = registerPrRoutes(app, prDeps);
  // #497: hive_pr's preload, over the repositories the Hive lists now (a Settings change takes the next call)
  preloadPr ??= preloaderOf({
    ...repoModel, log, github: githubFor,
    listed: async (repository) => (live === undefined ? undefined : githubRefs(await listRepositories(live.runtime.config, live.state, machineFor)).find((r) => r.repository === repository)), // #1045: hive_pr takes GitHub links only until #1051
  }, changesReader);
  registerPrGithubRoutes(app, prDeps); // comment, review, reply, resolve, merge (#592)
  registerForkRoutes(app, { requireLive, machineFor }); // POST /workspaces/:name/sync and GET /settings/remotes, a fork workspace's (#854)
  registerNestedRoute(app, { config: () => live?.runtime.config, machineFor }); // GET /settings/nested-repos (#653): also in setup mode, as /settings/remotes; #932: on the draft's machine
  // GET /settings/copilot-trust (#880): the saved workspaces only, none in setup mode, each against its own machine's Copilot (#1332)
  registerCopilotTrustRoute(app, { workspaces: () => live?.runtime.config.comb.workspaces ?? [], machineFor, isStopped });
  // GET /machines (#946, #1324) and POST /tools/check (#657): also in setup mode, for the Settings field of #933 and the tour
  const machineDeps: MachineRouteDeps = {
    machines, platform: process.platform, wsl: wslDeps, config: () => live?.runtime.config, detected,
    ghOf, stateOf: nodes.stateOf, forget: nodes.forget,
    language: () => effectiveLanguage(), onDetected: writeLateShell, hasWinget: installs.isAvailable,
  };
  registerMachineRoutes(app, machineDeps);
  registerNewWorkspaceRoutes(app, { // #1400
    requireLive, queueSave, saveSettings, log,
    folder: {
      machineFor, facts: () => wslHost({ platform: process.platform, wsl: wslDeps }), workspaces: () => live?.runtime.config.comb.workspaces ?? [],
      refusalOf: (machine) => distroRefusal(machineDeps, machine),
      hold: (machine) => { const held = { machine }; creatingOn.add(held); return () => { creatingOn.delete(held); }; },
    },
    remote: { tokenOf: account.tokenOf, ghOf, gitlabHosts: () => live?.runtime.config.gitlabHosts ?? [], credentialsEnv: deps.credentialsEnv },
  });
  const teller = nodeTeller({ machines: machineDeps, isClosing: () => closing, send: notifyMachines, fail: (line) => log.error(line) });
  tellNode = (machine) => void teller(machine); // #1314: the machines card changes by itself
  registerInstallRoutes(app, { platform: wingetHost.platform, jobs: installs, language: () => effectiveLanguage() }); // #1337: in setup mode too, as GET /machines
  // GET, POST and DELETE /machines/wsl:<distro>/installs (#1338): also in setup mode. On the daemon's host, outside the pool: no State holds them
  const distroInstalls = createDistroInstalls({ machines: machineDeps, ptys, hostCwd: home, onRead: notifyMachines, log });
  distroInstalls.register(app);
  // POST /report (#736): also in setup mode; the names it masks are read on each request
  registerReportRoutes(app, {
    home, log, version: appVersion, os: () => osLabel(osFacts(process.platform)), platform: process.platform, userHome: homedir(),
    names: () => liveNames({
      live: () => (live === undefined ? undefined : { config: live.runtime.config, state: live.state }),
      machineFor, credentialsEnv: deps.credentialsEnv, ghLogins: () => ghLoginsOf(account, distroToken), machine: machineNames,
    }),
  });
  registerUiErrorRoutes(app, { log, platform: process.platform, userHome: homedir() }); // also in setup mode, as /report

  // The usage group's ↻ (#223): `{ agent }` reads that agent only, `{}` every agent with plan limits (↻ todos); either replaces the held
  // reading, e.g. after a plan upgrade lowered the percent. The page only offers ↻ on agents with plan limits: anything else is a 400
  app.post('/plan-limits/refresh', async (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    if (!deps.readPlanLimits) {
      res.status(HTTP_NOT_IMPLEMENTED).json({ error: 'plan limits not supported' });
      return;
    }
    const asked: unknown = (req.body as { agent?: unknown } | undefined)?.agent;
    const agent = knownAgent(asked);
    if (asked !== undefined && (agent === undefined || !AGENTS[agent].planLimits)) {
      res.status(HTTP_BAD_REQUEST).json({ error: 'agent has no plan limits' });
      return;
    }
    const reason = await refreshPlanLimits(true, agent === undefined ? undefined : [agent]);
    if (reason === undefined) {
      res.json({ ok: true });
      return;
    }
    // #557: every failed ↻, every time. notePlanReason logs only a change, and NO_PLAN_READING is no agent's reason; the toast has copy only
    log.info(`plan limits refresh: ${reason}`);
    res.status(HTTP_BAD_GATEWAY).json({ error: reason });
  });

  // `hive stop` (with the UI header, like every dashboard POST). The answer goes out first; close() drops every connection, so
  // the callback runs on the next turn of the loop. close() itself is what the old will-quit ran: every worker killed. close() records the
  // Quit before its kills (#283).
  app.post('/stop', (_req: Request, res: Response) => {
    const onStop = deps.onStop;
    if (!onStop) {
      res.status(HTTP_NOT_IMPLEMENTED).json({ error: 'stop not supported' });
      return;
    }
    log.info('stop requested');
    res.json({ ok: true });
    setImmediate(onStop);
  });

  // The viewer's: `stops` is what a stop would kill or interrupt, for the Quit and Restart box (#1201); `ptys` the menu's lines (#192, #570):
  // every live worker whose task is still there, in worker order, then every terminal, labelled as the footer chips are, then every commands
  // stage's running command (#755). Nothing in setup mode.
  app.get('/ptys', (_req: Request, res: Response) => {
    const state = live?.state;
    const occupied = state?.workers.filter((w) => w.status !== 'empty' && w.runId !== undefined) ?? []; // #727: a commands run's worker has no pty; its command's line below counts it
    const terminals = (state?.terminals ?? []).filter((t) => t.asleep === undefined); // #696: a sleeping terminal has no pty to stop
    const runLines = state === undefined ? [] : occupied.flatMap((worker): LivePty[] => {
      if (!worker.runId) return [];
      const status = worker.status as LivePty['status'];
      const activity = activityOfWorker(state, worker);
      if (activity?.kind === 'local') return [{ id: worker.runId, status, label: activity.workspace }]; // a local session (#587): no task to open
      const task = taskOfWorker(state, worker);
      return task ? [{ id: worker.runId, taskId: taskId(task), status, label: taskLabel(task) }] : [];
    });
    const terminalLines = state === undefined ? [] : terminals.flatMap((terminal): LivePty[] => {
      const activity = state.activities.find((a) => a.id === terminal.activityId);
      if (activity?.kind === 'local') return [{ id: terminal.terminalId, status: 'terminal', label: activity.workspace }]; // no task to open (#292)
      const task = taskOfActivity(state, terminal.activityId);
      return task ? [{ id: terminal.terminalId, taskId: taskId(task), status: 'terminal', label: taskLabel(task) }] : [];
    });
    // #755: a commands stage's running command, under its task, so the menu bar's Stop reaches it; a terminal's status: it reports none
    const stageLines = state === undefined ? [] : state.activities.flatMap((activity): LivePty[] => {
      const task = activity.commands && taskOfActivity(state, activity.id);
      return activity.commands && task ? [{ id: activity.commands.ptyId, taskId: taskId(task), status: 'terminal', label: taskLabel(task) }] : [];
    });
    res.json({ stops: state === undefined ? NO_OPEN_WORK : stoppedByQuit(state, isInterrupted), ptys: [...runLines, ...terminalLines, ...stageLines] });
  });

  // Vite emits assets/*-[hash].js|css: one static mount instead of a route per file. express.static never lists a
  // directory nor leaves UI_DIR. Same position: after the host / origin middleware, so nothing changes for the API.
  // root (not a joined path) so send()'s dotfile check only looks at segments under UI_DIR: a repo checked out
  // under a dot-directory (e.g. a .claude worktree) would otherwise 404 every request, the leading segment
  // of the absolute path always failing containsDotFile.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.set('content-security-policy', pagePolicy(boundPort ?? 0)); // every page and asset below: the port's cookie never reaches another port (#467); frames only from the design frame route (#108). The Host check refused every request before listen bound the port
    next();
  });
  app.get('/', (_req: Request, res: Response) => res.sendFile('index.html', { root: UI_DIR }));
  app.use(express.static(UI_DIR));

  // Express 5 hands a listen error to this callback as well as to 'error': settling here is what makes a taken port reject (#466)
  function bind(port: number): Promise<HttpServer> {
    return new Promise((resolve, reject) => {
      const server = app.listen(port, '127.0.0.1', (err?: Error) => (err ? reject(err) : resolve(server)));
    });
  }

  // The last port first, so the window and the viewer's cookie keep their origin (the view state no longer depends on it, #484); held by
  // another program, or none recorded, the OS picks a free one (#466)
  async function bindFree(port: number | undefined): Promise<HttpServer> {
    if (port === undefined) return bind(0);
    try {
      return await bind(port);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
      log.info(`port ${port} taken: binding a free one`);
      return bind(0);
    }
  }

  async function listen(port: number | undefined): Promise<number> {
    await ptyRecords.load(); // #981: before the first pty
    const server = await bindFree(port);
    const address = server.address();
    const bound = typeof address === 'object' && address !== null ? address.port : 0;
    httpServer = server;
    // The terminals ride this port too (#407). The socket reads boundPort per upgrade, so nothing is admitted before the line below
    // #475: a run's terminal input is recorded under the task the pty's worker runs, or the pty id for a plain terminal
    const ptyDetail = (ptyId: string): string => { const worker = workerOf(ptyId); return (worker && live ? taskOfWorker(live.state, worker)?.item.id : undefined) ?? ptyId; };
    ptySocket = attachPtySocket(server, { ptys, port: () => boundPort, isConfigured: () => live !== undefined, isInstall: distroInstalls.has, secret: deps.secret, lsp, log, activityOf: (ptyId) => (live === undefined ? undefined : activityOfPty(live.state, ptyId)), ...(deps.runMode === undefined ? {} : { onViewerInput: viewerInput(deps.runMode, ptyDetail) }) });
    boundPort = bound;
    log.info(`listening port=${bound}`);
    // Hive mode (#466): the Runtime is built on the bound port, hooks.json included, before the first dispatch
    if (deps.runtime && deps.state) {
      live = { runtime: await activate(deps.runtime.config, deps.runtime.sources), state: withWorkspaces(deps.state, deps.runtime.config) };
      await installShims(deps.runtime.config); // #800: hive.ts skips configure(); awaited, so no pty spawns before the shims exist
      await retainProposals(deps.runtime.config); // #1405: a workspace a hand edit removed while the Hive was down
      await warnGitlabForks(deps.runtime.config, machineFor, log); // #1045, decision 16: a GitLab fork already in the file loads, its workspace named once in hive.log
    }
    pollTimer = setInterval(() => void tick(), POLL_INTERVAL_MS); // no-op until configured
    planLimitsTimer = setInterval(() => void refreshPlanLimits(), PLAN_LIMITS_INTERVAL_MS); // no-op until configured or without the dep
    readLoop?.start(); // #180: a round now, then every POLL_INTERVAL_MS
    sampler.start(); // #975: in setup mode too; without healthWorker it starts nothing
    return bound;
  }

  async function close(reason = 'close'): Promise<void> {
    closing = true;
    nodes.close(); // #1314: before anything awaited, so a caller waiting for a download never holds the quit
    if (pollTimer) clearInterval(pollTimer);
    if (planLimitsTimer) clearInterval(planLimitsTimer);
    evaluator.abortAll(); // #877: a Quit ignores what its aborts cause (cleanStop)
    await benchRunner.abortAll(); // #472: every loop aborted and its run daemons stopped; the boot guard marks the runs interrupted
    await benchRuns.close(); // #475: the frozen run daemon this Hive booted never outlives it
    await benchEvaluator.abortAll(); // #474: a Quit drops the running evaluations and waits (bounded) for their cleanup (sample, eval worktree)
    await readLoop?.stop(); // #180: the running round and every refetch settle first: the database never closes under a transaction
    readModel?.close();
    readModel = undefined; // a second close() closes nothing twice
    githubFlow?.controller.abort(); // a pending login is not a child process; without this it would poll GitHub to expiry after shutdown
    claudeAdd.close(); // #955: a pending setup-token is a child process; it never outlives the daemon
    await githubAdd.close(); // #960: a pending gh is a child process, and its scratch dir holds what gh wrote
    installs.close(); // #1337: a running winget is a child process; it never outlives the daemon
    // Every stop path is a Quit (#283): POST /stop (its onStop calls this), SIGTERM and SIGINT (run.ts) and the embedded close. Saved before
    // the kills, so their exits are ignored and the next boot resumes the tasks in flight instead of reporting a crash. Once: a second close()
    // finds cleanStop already set.
    if (live && !live.state.cleanStop) {
      await sleepTerminals(live.runtime);
      wiring.quit(live.state, reason); // #742: once, as the quit itself
      await dispatch({ type: 'quit' });
    }
    held.releaseAll(); // #268: no timer outlives the server, no held Stop hangs
    backoffs.close(); // #805: no retry outlives the server
    treeWatch.close(); // #502: no watcher, poll or lease timer outlives the server
    keepAwake.stop(); // #226: no power assertion outlives the server
    await Promise.all([distroInstalls.close(), pool.killAll()]); // #1338: the installs' terminals are outside the pool; children of the Hive: none should outlive it; awaited so the sessions are gone before the process is
    await ptyRecords.flush(); // #981: the exit times those kills left, before the process goes
    worktreesSize.stop(); // #982: before the links close, or each connected distro's folder would be logged as one that could not be read
    registry.close(); // #945: no distro's helper outlives the Hive; after the kills, as the decision orders
    semaphores?.stop(); // #798: no sweep outlives the server; after the kills, whose exits free permits and could re-arm it
    await shimsInstall; // #800: no install writes into a home that is going away
    // #780: no language server outlives the Hive. After registry.close() (#1347): a closed link ends a distro's servers with their trees, while
    // asking one to stop first could hold the quit on a distro that does not answer. Its console run then ends as failed
    await lsp.stopAll();
    usage?.close(); // #271: after the quit's records, the last it keeps
    usage = undefined; // a second close() closes nothing twice
    telemetry.close(); // #761: after the quit's records too; what it has not sent goes on the next start
    await sampler.stop(); // #975: after the kills: a thread blocked on a home that stopped answering must not keep the workers alive
    const server = httpServer;
    httpServer = undefined; // a second close() (Electron will-quit after a test's after hook, or vice versa) is a no-op
    if (!server) return;
    ptySocket?.close(); // closeAllConnections() does not reach an upgraded socket: an open terminal would hold server.close() forever (#407)
    ptySocket = undefined;
    server.closeAllConnections(); // drops open SSE streams so close() does not wait for them
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }

  return { dispatch, poll, reportRetry, boot, refreshPlanLimits, listen, close, getState: () => live?.state, notifyReadModel,
    refetchIssue: (repository: string, number: number) => readLoop?.refetch(repository, number) ?? Promise.resolve<RefetchOutcome>('skipped') };
}
