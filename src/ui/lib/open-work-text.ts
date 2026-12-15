// The open work as text (#1201), one wording for the Quit and Restart box (main.ts) and the shutdown dialog. No DOM: the main process imports it.
import type { OpenWork, OpenWorkItem } from '../../types.js';
import { t, tPlural } from '../i18n.js';

const MAX_GROUPS = 10; // a system box never scrolls: past these its buttons would leave the screen
const MAX_EXPERIMENTS = 5; // apart from the groups, so many activities never hide an experiment
const MENU_LABEL_MAX = 35;
// \p{Cs}: a lone surrogate left when the cut splits an emoji
const TRAILING_BREAK = /[\s\p{P}\p{Cs}]+$/u;

/** A label in the menu (#243) or the box: past MENU_LABEL_MAX it is cut at the last space after the task number, else hard, plus "…". */
export function menuLabel(label: string): string {
  if (label.length <= MENU_LABEL_MAX) return label;
  const head = label.slice(0, MENU_LABEL_MAX - 1);
  const space = head.lastIndexOf(' ');
  const cut = space > head.indexOf(' ') ? head.slice(0, space) : head;
  return `${cut.replace(TRAILING_BREAK, '')}…`;
}

/** What one activity holds, in one line: its stages, how many free sessions and terminals, its commands. */
export function itemsText(items: readonly OpenWorkItem[]): string {
  const count = (kind: OpenWorkItem['kind']): number => items.filter((i) => i.kind === kind).length;
  const counted = (family: 'openWork.session' | 'openWork.terminal', n: number): string[] => (n === 0 ? [] : [tPlural(family, n, { n })]);
  return [
    ...items.filter((i) => i.kind === 'stage').map((i) => (i.name === undefined ? t('openWork.stageUnnamed') : t('openWork.stage', { name: i.name }))),
    ...counted('openWork.session', count('session')),
    ...counted('openWork.terminal', count('terminal')),
    ...items.filter((i) => i.kind === 'command').map((i) => t('openWork.command', { name: i.name ?? '' })),
  ].join(', ');
}

export const experimentText = (name: string): string => t('openWork.experiment', { name });

const capped = (lines: readonly string[], max: number): string[] =>
  lines.length <= max ? [...lines] : [...lines.slice(0, max), t('openWork.more', { n: lines.length - max })];

/** The box's detail: a line per activity, then a line per experiment, each list cut on its own. */
export function boxText({ groups, experiments }: OpenWork): string {
  const lists = [
    capped(groups.map((g) => `${menuLabel(g.title)}: ${itemsText(g.items)}`), MAX_GROUPS),
    capped(experiments.map((name) => experimentText(menuLabel(name))), MAX_EXPERIMENTS),
  ];
  return lists.filter((lines) => lines.length > 0).map((lines) => lines.join('\n')).join('\n\n');
}
