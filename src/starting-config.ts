// The hive.config.json an empty home starts with (#657): every key the parser requires, each with the value a new Settings form saves (the
// shared defaults and DEFAULT_CONFIG, never a copy of them), so a form opened on it saves it back unchanged; no workspace and no source, the
// Hive's own tasks on, and one flow, delivery, which the tour's flow step points at.
import { DEFAULT_CONFIG } from './config.js';
import { DEFAULT_PREFIX, HIVE_SOURCE } from './tasks.js';
import {
  APPROVAL_MINUTES_DEFAULT, CLEAN_EXPERIMENT_DEFAULTS, CLOSE_TAB_DEFAULTS, CONSOLE_LINES_DEFAULT, DEFAULT_AGENT, DELETE_ACTIVITY_DEFAULTS, EDITOR_DEFAULTS, END,
  FILE_ICONS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIDEBARS_PER_VIEW_DEFAULTS, SIGNALS_DEFAULTS, SLEEP_NOTICE_DEFAULTS, VIEWER_DEFAULTS,
  type Config, type Flow,
} from './types.js';

export const STARTING_FLOW = 'delivery';

// No stage reads a source column (no from) and no transition writes one: there is no source; the Hive's tasks enter at Spec, the first stage.
// Plan and Dev resume the session before them; CI has none, so its way back to Dev names Dev's (continueOf), as In Review's feedback does.
const DELIVERY: Flow = {
  name: STARTING_FLOW,
  stages: [
    { name: 'Spec', from: {}, prompt: '/hive:new-spec {title}\n\n{body}', verdicts: ['bounded', 'plan'] },
    { name: 'Plan', from: {}, prompt: '/hive:new-plan {result.spec}', session: 'continue' },
    { name: 'Dev', from: {}, prompt: '/hive:new-build', session: 'continue' },
    { name: 'CI', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'required', rerunOnce: false, timeout: '15m' },
    { name: 'In Review', from: {}, action: 'wait', conditions: ['approval'] },
    { name: 'Done', from: {}, action: 'deleteActivity', after: '12h' },
  ],
  transitions: [
    { from: 'Spec', to: 'Plan', when: 'verdict', verdict: 'plan' },
    { from: 'Spec', to: 'Dev', when: 'verdict', verdict: 'bounded' },
    { from: 'Plan', to: 'Dev', when: 'done' },
    { from: 'Dev', to: 'CI', when: 'done' },
    { from: 'CI', to: 'In Review', when: 'passed' },
    { from: 'CI', to: 'Dev', when: 'ciFailed', prompt: 'CI failed, verify and fix it\n\n{result.ci.output}', maxTries: 2, session: { continueOf: 'Dev' } },
    { from: 'In Review', to: 'Done', when: 'passed' },
    { from: 'In Review', to: 'Dev', when: 'feedback', session: { continueOf: 'Dev' } },
    { from: 'Done', to: END, when: 'done' },
  ],
};

/** What the boot writes to an empty home (#657). */
export function startingConfig(): Config {
  return {
    ...DEFAULT_CONFIG, // logLevel, the per-agent keys, budget, usageRules, reviewer and mcp, as a first save writes them
    comb: { prefix: DEFAULT_PREFIX, workspaces: [], sources: [], flows: [DELIVERY], commands: [], hiveSource: true, createIn: HIVE_SOURCE },
    commandSemaphores: [],
    ...VIEWER_DEFAULTS, ...CLOSE_TAB_DEFAULTS, ...SLEEP_NOTICE_DEFAULTS,
    deleteActivity: DELETE_ACTIVITY_DEFAULTS, cleanExperiment: CLEAN_EXPERIMENT_DEFAULTS,
    shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
    showGithubQuota: false, defaultAgent: DEFAULT_AGENT, theme: 'system', terminalFont: '', trustedDomains: [], gitlabHosts: [], variables: {},
    consoleLines: CONSOLE_LINES_DEFAULT, shortcuts: {}, editor: EDITOR_DEFAULTS, fileIcons: FILE_ICONS_DEFAULTS,
    sidebarsPerView: SIDEBARS_PER_VIEW_DEFAULTS, signals: SIGNALS_DEFAULTS, accounts: {},
  };
}
