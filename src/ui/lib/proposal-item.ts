// An item of a proposal in words (#1411): its name and place in Settings, today's value against the proposed one as lines, and what it does
// to other workspaces. Pure.
import { isLanguageId } from '../../languages.js';
import type {
  AffectedWorkspace, ProposalItems, ProposalKind, ProposedCommand, ProposedItem, ProposedItemOf, ProposedSemaphore, ProposedTool, ShownItem, VariableValue,
} from '../../types.js';
import { type MessageKey, t } from '../i18n.js';
import { listText } from './proposals.js';
import { type SideLine, sideAgainstBase } from './update-diff.js';
import { valueWords } from './variable-view.js';
import { hasHidden, visibleText } from './visible-text.js';

/** The setting's name, and where it is in Settings. */
export interface ItemTitle { name: string; isMono: boolean; place: string }
/** What the page says of an item. lines: the diff; an applied item's are its new value, with no mark. */
export interface ItemView extends ItemTitle { lines: SideLine[]; isAlreadySet: boolean; hidesText: boolean; outOfDate?: string; affects: { workspace: string; text: string }[] }

interface KindWords<K extends ProposalKind> {
  title(item: ProposedItemOf<K>): ItemTitle;
  /** A value as lines: today's, the one it was, or the proposed one. */
  lines(value: ProposalItems[K]['value'], item: ProposedItemOf<K>): string[];
  /** What the item sets outside its value. */
  extras?(item: ProposedItemOf<K>): string[];
}

const plain = (name: string, place: string): ItemTitle => ({ name, isMono: false, place });
const linesOf = (text: string): string[] => (text === '' ? [] : text.split('\n'));
const placeIn = (section: 'workspaces' | 'execution', rest: MessageKey): string => `${t(`settings.section.${section}`)} · ${t(rest)}`;
const languageName = (language: string): string => (isLanguageId(language) ? t(`editor.language.${language}`) : language);

const textOf = (name: MessageKey, place: () => string) => ({ title: () => plain(t(name), place()), lines: (value: string) => linesOf(value) });

function semaphoreLine(semaphore: ProposedCommand['semaphore']): string[] {
  if (semaphore === undefined) return [];
  return [typeof semaphore === 'string' ? t('proposal.line.semaphore', { name: semaphore }) : t('proposal.line.semaphoreWhole', { ...semaphore })];
}

// An empty text is a value of a variable, unlike an empty script: a blank line would say nothing
const variableLines = (value: VariableValue): string[] => {
  if (typeof value !== 'string') return [valueWords(value)];
  if (value === '') return [t('proposal.line.empty')];
  // A text that reads like the words for no value, yes, no or empty is quoted, or the two would look the same
  return [t('proposal.line.empty'), ...[null, true, false].map(valueWords)].includes(value) ? [JSON.stringify(value)] : linesOf(value);
};

const hereWords = (here: boolean): string => t(here ? 'proposal.line.hereOn' : 'proposal.line.hereOff');
const isAlone = (sent: object): boolean => Object.keys(sent).length === 1;

function semaphoreLines({ limit, reservation }: ProposedSemaphore, sent: ProposedSemaphore): string[] {
  const isBare = isAlone(sent);
  return [
    ...(limit === undefined ? [] : [isBare ? String(limit) : t('proposal.line.limit', { limit })]),
    ...(reservation === undefined ? [] : [isBare ? reservation : t('proposal.line.reservation', { reservation })]),
  ];
}

function semaphorePlace({ limit, reservation }: ProposedSemaphore): string {
  const named: MessageKey[] = [...(limit === undefined ? [] : ['settings.semaphores.limit' as const]), ...(reservation === undefined ? [] : ['settings.semaphores.reservation' as const])];
  return [t('settings.semaphores.title'), ...named.map((key) => t(key))].join(' · ');
}

function toolLines({ enabled, args = [], here }: ProposedTool, sent: ProposedTool): string[] {
  const text = args.join(' ');
  return [
    ...(enabled === undefined ? [] : [t(enabled ? 'proposal.line.on' : 'proposal.line.off')]),
    ...(text === '' ? [] : [isAlone(sent) ? text : t('proposal.line.args', { args: text })]),
    ...(here === undefined ? [] : [hereWords(here)]),
  ];
}

function toolPlace(kind: 'formatter' | 'checker', language: string, sent: ProposedTool): string {
  const isArgs = sent.args !== undefined && isAlone(sent);
  return t(isArgs ? `proposal.place.${kind}Args` : `proposal.place.${kind}`, { language: languageName(language) });
}

// By kind, so a new one fails tsc until it has its words
const KINDS: { [K in ProposalKind]: KindWords<K> } = {
  setup: textOf('settings.workspaces.setup', () => t('proposal.place.setup')),
  teardown: textOf('settings.workspaces.teardown', () => t('proposal.place.teardown')),
  setupTimeout: textOf('settings.workspaces.stepTimeout', () => placeIn('workspaces', 'settings.workspaces.setup')),
  teardownTimeout: textOf('settings.workspaces.stepTimeout', () => placeIn('workspaces', 'settings.workspaces.teardown')),
  baseBranch: textOf('settings.baseBranch', () => placeIn('execution', 'settings.baseBranch.perWorkspace')),
  nestedRepo: textOf('proposal.name.nestedRepo', () => t('proposal.place.nestedRepo')),
  variable: { title: ({ name }) => ({ name, isMono: true, place: t('settings.section.variables') }), lines: variableLines },
  command: {
    title: ({ name }) => plain(name, t('proposal.place.command')),
    lines: ({ command, semaphore }) => [...linesOf(command), ...semaphoreLine(semaphore)],
    // A new command's timeout and its absence from the menu sit outside its value: the user must not apply what they never saw
    extras: ({ create }) => [
      ...(create?.timeout === undefined ? [] : [t('proposal.line.timeout', { timeout: create.timeout })]), ...(create?.menu === false ? [t('proposal.line.offMenu')] : []),
    ],
  },
  semaphore: { title: ({ name, value }) => plain(name, semaphorePlace(value)), lines: (value, item) => semaphoreLines(value, item.value) },
  formatter: { title: ({ tool, language, value }) => plain(tool, toolPlace('formatter', language, value)), lines: (value, item) => toolLines(value, item.value) },
  checker: { title: ({ tool, language, value }) => plain(tool, toolPlace('checker', language, value)), lines: (value, item) => toolLines(value, item.value) },
  languageServer: { title: ({ language }) => plain(t('settings.server'), t('proposal.place.languageServer', { language: languageName(language) })), lines: ({ here }) => [hereWords(here)] },
};
const wordsOf = <K extends ProposalKind>(kind: K): KindWords<K> => KINDS[kind];

const rawTitle = (item: ProposedItem): ItemTitle => wordsOf<ProposalKind>(item.kind).title(item);
export function itemTitle(item: ProposedItem): ItemTitle {
  const { name, place, isMono } = rawTitle(item);
  return { name: visibleText(name), place: visibleText(place), isMono };
}

function proposedLines(item: ProposedItem): string[] {
  const words = wordsOf<ProposalKind>(item.kind);
  return [...words.lines(item.value, item), ...(words.extras?.(item) ?? [])];
}
/** Whether what the item would write has a character that does not show: it starts unticked, so the user looks at it first. */
export function hidesText(item: ProposedItem): boolean {
  const { name, place } = rawTitle(item);
  return [name, place, ...proposedLines(item)].some(hasHidden);
}

// The keys sorted: two values that differ only in their order are the same
const valueText = (value: unknown): string | undefined => JSON.stringify(value, (_key, inner: unknown) =>
  (typeof inner === 'object' && inner !== null && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner));

const DIFF_CELLS_MAX = 1_000_000; // past it the line diff, O(n·m), would freeze the page
function diffOf(item: ShownItem, today: readonly string[], proposed: readonly string[]): { lines: SideLine[]; isAlreadySet: boolean } {
  const marked = (mark: SideLine['mark'], texts: readonly string[]): SideLine[] => texts.map((text) => ({ mark, text }));
  if (item.applied) return { lines: marked(' ', proposed), isAlreadySet: false };
  const whole = [...marked('−', today), ...marked('+', proposed)];
  const lines = today.length * proposed.length > DIFF_CELLS_MAX ? whole : sideAgainstBase(today, proposed);
  if (item.today === undefined || lines.some((line) => line.mark !== ' ')) return { lines, isAlreadySet: false };
  // Lines that read the same are not proof: the values are what the apply writes
  const isAlreadySet = valueText(item.today) === valueText(item.value);
  return { lines: isAlreadySet ? lines : whole, isAlreadySet };
}

function changedText({ kind }: ShownItem, was: readonly string[], today: readonly string[]): string {
  if (was.length > 1 || today.length > 1) return t('proposal.item.changed');
  const none = t(kind === 'setupTimeout' || kind === 'teardownTimeout' ? 'settings.commands.timeoutPlaceholder' : 'variables.none');
  return t('proposal.item.changedFrom', { was: was[0] ?? none, today: today[0] ?? none });
}

function commandsText(workspace: string, names: readonly string[], { limit, reservation }: ProposedSemaphore): string {
  const vars = { workspace, commands: listText(names) };
  if (limit === undefined) return t('proposal.also.reservation', vars);
  return t(reservation === undefined ? 'proposal.also.limit' : 'proposal.also.both', vars);
}

function scopeText(workspace: string, tool: string, { enabled, args }: ProposedTool): string {
  if (enabled === undefined) return t('proposal.also.args', { workspace });
  if (!enabled) return t('proposal.also.off', { workspace, tool });
  return t(args === undefined ? 'proposal.also.on' : 'proposal.also.onArgs', { workspace, tool });
}

// The reach says which workspace and what of it; the keys the item names say what changes there
function affectedText(item: ShownItem, { workspace, reach }: AffectedWorkspace): string {
  if (reach.kind === 'commands') return commandsText(workspace, reach.names, item.kind === 'semaphore' ? item.value : {});
  return item.kind === 'formatter' || item.kind === 'checker' ? scopeText(workspace, item.tool, item.value) : scopeText(workspace, '', {});
}

/** The item as the page draws it. */
export function itemView(item: ShownItem): ItemView {
  const words = wordsOf<ProposalKind>(item.kind);
  const valueLines = (value: ShownItem['today']): string[] => (value === undefined ? [] : words.lines(value, item));
  const today = valueLines(item.today);
  const { lines, isAlreadySet } = diffOf(item, today, proposedLines(item));
  return {
    ...itemTitle(item), lines: lines.map(({ mark, text }) => ({ mark, text: visibleText(text) })), isAlreadySet, hidesText: hidesText(item),
    ...(item.isOutOfDate ? { outOfDate: visibleText(changedText(item, valueLines(item.was), today)) } : {}),
    affects: item.affects.map((affected) => ({ workspace: affected.workspace, text: visibleText(affectedText(item, affected)) })),
  };
}
