// The find's matches in lines the editor hides (#1233): Monaco counts and steps to them with nothing on screen. Pure: the hook reads Monaco.
import type { LineRange } from './template-view.js';

/** The open find, each match as the lines it covers. */
export interface FindSnapshot { matches: readonly LineRange[]; current?: LineRange; isReplaceOpen: boolean }
export interface HiddenMatches { count: number; isAll: boolean; isCurrent: boolean; isReplaceOpen: boolean }

// The look merges consecutive hidden lines into one range, so a match all of whose lines are hidden sits in one of them
const isHidden = ({ from, to }: LineRange, hidden: readonly LineRange[]): boolean => hidden.some((range) => range.from <= from && to <= range.to);

/** What the note says, or undefined when no match is hidden. */
export function hiddenMatchesOf({ matches, current, isReplaceOpen }: FindSnapshot, hidden: readonly LineRange[]): HiddenMatches | undefined {
  const count = matches.filter((match) => isHidden(match, hidden)).length;
  if (count === 0) return undefined;
  return { count, isAll: count === matches.length, isCurrent: current !== undefined && isHidden(current, hidden), isReplaceOpen };
}
