// The Settings page's sections (#510): their order, which one owns each draft field and what is unsaved. Pure, so node:test
// checks it; the page, the footer and settings-form's problems all read it.
import { type LanguageId, LOCAL_MACHINE, type MachineId } from '../../types.js';
import type { SettingsDraft } from './settings-form.js';

export const SETTINGS_SECTIONS = ['workspaces', 'flow', 'execution', 'mcp', 'variables', 'rules', 'app', 'editor', 'shortcuts', 'maintenance'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
// Maintenance's actions run at once (#181) and mcp's and variables' controls save themselves (#1262): no draft field lives there, so no save bar, and both
// need a configured Hive
const OWN_SAVE = ['mcp', 'variables', 'maintenance'] as const;
export type FormSection = Exclude<SettingsSection, (typeof OWN_SAVE)[number]>;
export const isFormSection = (section: SettingsSection): section is FormSection => !(OWN_SAVE as readonly SettingsSection[]).includes(section);
/** Where the page is (#514): a section, and inside flow optionally one source's detail, by row id; language (#780): editor opens on it. machine (#1347): the distro an install was asked for, which then shows as one in use; never this computer. */
/** `stage` is a stage's draft row id (#689). `newFlow` (#565): flow opens with the + fluxo form shown, its field focused. `keptOut` (#1392): the source's page scrolls to its tasks kept out. `variable` (#1262): the variable whose form opens; '' a new one's. `from` (#1262): the template whose variables column led here: the way back names it, and `list` puts a variable created on the way in its header. `folder` (#1400): a folder to add as a new unsaved workspace. `proposal` (#1410): the saved workspace whose proposal page shows, in workspaces. `workspace` (#1410): the saved workspace whose card the page lands on. Names and not row ids: they survive a remount. */
export interface SettingsView { section: SettingsSection; source?: string; language?: LanguageId; machine?: MachineId; stage?: string; newFlow?: true; keptOut?: true; variable?: string; from?: { template: string; list?(name: string): void }; folder?: { path: string; machine: MachineId; name: string }; proposal?: string; workspace?: string }
/** Settings on a language (#780), with the distro whose install is asked for (#1347). */
export const languageView = (language: LanguageId, machine: MachineId = LOCAL_MACHINE): SettingsView =>
  ({ section: 'editor', language, ...(machine === LOCAL_MACHINE ? {} : { machine }) });

// A Record over every draft key: a new SettingsDraft field fails tsc until it is given a section.
export const SECTION_OF: Record<keyof SettingsDraft, FormSection> = {
  workspaces: 'workspaces', commands: 'workspaces', commandSemaphores: 'rules', // #803: the card lives in rules
  prefix: 'flow', hiveSource: 'flow', createIn: 'flow', sources: 'flow', auth: 'flow', flows: 'flow', stages: 'flow', transitions: 'flow', end: 'flow', gitlabHosts: 'flow', // #1044: the card under the connections
  defaultAgent: 'execution', agentArgs: 'execution', agentModels: 'execution', agentTiers: 'execution', agentEnabled: 'execution',branch: 'execution', baseBranch: 'execution', approvalMinutes: 'execution', rateLimitWaitMinutes: 'execution', shutdownIdleMinutes: 'execution', deleteActivity: 'execution', cleanExperiment: 'execution',
  claudePlanSidebar: 'execution', // #1261
  keepDeletedOut: 'execution', // #1392
  closeSessionTab: 'execution', closeStageTab: 'execution', closeSessionTabNotice: 'execution', closeStageTabNotice: 'execution', // #614
  closeTerminalTab: 'execution', closeTerminalTabNotice: 'execution', // #696
  sleepNotice: 'execution', sleepAutoNotice: 'execution', sleepIdleNotice: 'execution', sleepAllNotice: 'execution', // #672
  accounts: 'execution', // #964: the card follows the agents card
  budgetHour: 'rules', budgetDay: 'rules', rules: 'rules', showGithubQuota: 'rules', signals: 'rules',
  language: 'app', theme: 'app', fileIcons: 'app', sidebarsPerView: 'app', terminalFont: 'app', trustedDomains: 'app', consoleLines: 'app', linuxStallLimit: 'app', logLevel: 'app', onClose: 'app', notifications: 'app', checkUpdates: 'app',
  editor: 'editor', // #780
  shortcuts: 'shortcuts',
};

const DRAFT_KEYS = Object.keys(SECTION_OF) as (keyof SettingsDraft)[];

/** The draft keys whose value differs from the saved draft. Row ids are generated once per draft and kept, so they compare equal. */
export const unsavedKeys = (saved: SettingsDraft, draft: SettingsDraft): (keyof SettingsDraft)[] =>
  DRAFT_KEYS.filter((key) => JSON.stringify(saved[key]) !== JSON.stringify(draft[key]));

/** The sections those keys belong to, each once, in nav order. */
export const unsavedSections = (keys: readonly (keyof SettingsDraft)[]): FormSection[] =>
  SETTINGS_SECTIONS.filter((s): s is FormSection => keys.some((key) => SECTION_OF[key] === s));

export const fold = (text: string): string => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
