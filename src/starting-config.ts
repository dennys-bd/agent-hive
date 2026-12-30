// The hive.config.json an empty home starts with (#657): every key the parser requires, each with the value a new Settings form saves (the
// shared defaults and DEFAULT_CONFIG, never a copy of them), so a form opened on it saves it back unchanged; no workspace and no source, the
// Hive's own tasks on, and one flow, delivery, which the tour's flow step points at.
import { DEFAULT_CONFIG } from './config.js';
import { buildFlow, defaultOptions } from './flow-templates.js';
import { DEFAULT_PREFIX, HIVE_SOURCE } from './tasks.js';
import {
  APPROVAL_MINUTES_DEFAULT, CLEAN_EXPERIMENT_DEFAULTS, CLOSE_TAB_DEFAULTS, CONSOLE_LINES_DEFAULT, DEFAULT_AGENT, DELETE_ACTIVITY_DEFAULTS, EDITOR_DEFAULTS, END_DEFAULTS,
  FILE_ICONS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIDEBARS_PER_VIEW_DEFAULTS, SIGNALS_DEFAULTS, SLEEP_NOTICE_DEFAULTS, VIEWER_DEFAULTS,
  type Config,
} from './types.js';

/** The template a new home starts on, untouched, and so its flow's name. No stage reads a source column: there is no source, and the Hive's tasks enter at Spec. */
export const STARTING_FLOW = 'delivery';

/** What the boot writes to an empty home (#657). */
export function startingConfig(): Config {
  return {
    ...DEFAULT_CONFIG, // logLevel, the per-agent keys, budget, usageRules, reviewer and mcp, as a first save writes them
    comb: { prefix: DEFAULT_PREFIX, workspaces: [], sources: [], flows: [buildFlow(STARTING_FLOW, defaultOptions(), { name: STARTING_FLOW, taken: [], agent: DEFAULT_AGENT })], commands: [], end: END_DEFAULTS, hiveSource: true, createIn: HIVE_SOURCE },
    commandSemaphores: [],
    ...VIEWER_DEFAULTS, ...CLOSE_TAB_DEFAULTS, ...SLEEP_NOTICE_DEFAULTS,
    deleteActivity: DELETE_ACTIVITY_DEFAULTS, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
    showGithubQuota: false, defaultAgent: DEFAULT_AGENT, theme: 'system', terminalFont: '', trustedDomains: [], gitlabHosts: [], variables: {}, variableDefinitions: {},
    consoleLines: CONSOLE_LINES_DEFAULT, shortcuts: {}, editor: EDITOR_DEFAULTS, fileIcons: FILE_ICONS_DEFAULTS,
    sidebarsPerView: SIDEBARS_PER_VIEW_DEFAULTS, signals: SIGNALS_DEFAULTS, accounts: {},
  };
}
