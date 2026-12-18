// The find of the plugins view's open item (#1233): ⌘F opens Monaco's own find on its text, and the matches in the lines the look hides are
// counted for the note above the text, since Monaco counts and steps to them too.
import type { editor, IRange } from 'monaco-editor';
import { useEffect, useRef } from 'react';
import { isSettingsClosed, onShortcutKey } from '@/lib/dock-layout';
import { type HiddenMatches, hiddenMatchesOf } from '@/lib/hidden-matches';
import type { LineRange } from '@/lib/template-view';

type View = editor.IStandaloneCodeEditor;
// Monaco's find controller (contrib/find, monaco-editor 0.52), only what is used here: getContribution is public, the controller untyped
interface FindState {
  searchString: string; isRegex: boolean; matchCase: boolean; wholeWord: boolean; searchScope: IRange[] | null;
  matchesPosition: number; // the current match, from 1; 0 for none
  isRevealed: boolean; isReplaceRevealed: boolean; loop: boolean;
  onFindReplaceStateChange(listener: (change: { isRevealed: boolean; isReplaceRevealed: boolean }) => void): { dispose(): void };
}
interface FindStart {
  forceRevealReplace: boolean; seedSearchStringFromSelection: 'none'; seedSearchStringFromNonEmptySelection: boolean; seedSearchStringFromGlobalClipboard: boolean;
  shouldFocus: number; shouldAnimate: boolean; updateSearchScope: boolean; loop: boolean;
}
interface FindController extends editor.IEditorContribution { getState(): FindState; start(options: FindStart): Promise<void> }

export interface ItemFind {
  hidden: readonly LineRange[]; wordSeparators: string;
  onFind?(matches: HiddenMatches | undefined): void; // undefined: no hidden match, or the find is closed
  findReturn?: number; // bumped after a mode switch: an open find takes the focus back, its query and current match kept
}

const FIND_ID = 'editor.contrib.findController';
const FOCUS_FIND_INPUT = 1; // Monaco's FindStartFocusAction.FocusFindInput
const MATCHES_LIMIT = 19_999; // the widget's own: past it, its count stops too
const SETTLE_MS = 300; // one note, and one announcement, per pause in typing or stepping

const findOf = (view: View): FindController | null => view.getContribution<FindController>(FIND_ID);

// The widget's own search again: it reports a count and a position, never the ranges
function matchesOf(view: View, state: FindState, wordSeparators: string): IRange[] {
  const model = view.getModel();
  if (model === null) return [];
  // A scope over several lines is searched as whole lines, as the widget does.
  // ponytail: the scope as it was set; the widget's own follows the edits, so after one the count can be off until the scope is set again
  const scope = state.searchScope?.map((s) => (s.startLineNumber === s.endLineNumber ? s : { ...s, startColumn: 1, endColumn: model.getLineMaxColumn(s.endLineNumber) })) ?? [model.getFullModelRange()];
  return model.findMatches(state.searchString, scope, state.isRegex, state.matchCase, state.wholeWord ? wordSeparators : null, false, MATCHES_LIMIT).map(({ range }) => range);
}

function readHidden(view: View, state: FindState, { hidden, wordSeparators }: ItemFind): HiddenMatches | undefined {
  if (!state.isRevealed || hidden.length === 0) return undefined;
  const matches = matchesOf(view, state, wordSeparators).map((range): LineRange => ({ from: range.startLineNumber, to: range.endLineNumber }));
  return hiddenMatchesOf({ matches, current: matches[state.matchesPosition - 1], isReplaceOpen: state.isReplaceRevealed }, hidden);
}

// Typing, stepping and edits settle first; opening or closing the find or its replace field, and a mode switch, report at once
function useHiddenMatches(view: View | undefined, props: ItemFind): void {
  const latest = useRef(props);
  useEffect(() => { latest.current = props; });
  const look = useRef<{ now(): void; settle(): void }>(undefined);
  useEffect(() => {
    const state = view && findOf(view)?.getState();
    if (view === undefined || state === undefined) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const now = (): void => {
      clearTimeout(timer);
      latest.current.onFind?.(readHidden(view, state, latest.current));
    };
    const settle = (): void => {
      clearTimeout(timer);
      timer = setTimeout(now, SETTLE_MS);
    };
    look.current = { now, settle };
    const changing = state.onFindReplaceStateChange((change) => (change.isRevealed || change.isReplaceRevealed ? now() : settle()));
    const typing = view.onDidChangeModelContent(settle);
    return () => {
      clearTimeout(timer);
      changing.dispose();
      typing.dispose();
      look.current = undefined;
      latest.current.onFind?.(undefined); // the next view's find starts closed
    };
  }, [view]);
  const { hidden } = props;
  const wasHiding = useRef(hidden.length > 0);
  useEffect(() => {
    const isHiding = hidden.length > 0;
    const isSwitch = wasHiding.current !== isHiding; // an edit moves the hidden lines, a mode switch brings or drops them
    wasHiding.current = isHiding;
    if (isSwitch) look.current?.now();
    else look.current?.settle();
  }, [hidden]);
}

// After a mode switch: the current match in the centre and the focus in the find's field, the query as it was
function useFindReturn(view: View | undefined, { findReturn = 0, wordSeparators }: ItemFind): void {
  const applied = useRef(findReturn);
  const separators = useRef(wordSeparators);
  useEffect(() => { separators.current = wordSeparators; });
  useEffect(() => {
    if (view === undefined || applied.current === findReturn) return;
    applied.current = findReturn;
    const find = findOf(view);
    const state = find?.getState();
    if (!find || !state?.isRevealed) return;
    const current = matchesOf(view, state, separators.current)[state.matchesPosition - 1];
    if (current !== undefined) view.revealRangeInCenter(current);
    void find.start({
      forceRevealReplace: false, seedSearchStringFromSelection: 'none', seedSearchStringFromNonEmptySelection: false, seedSearchStringFromGlobalClipboard: false,
      shouldFocus: FOCUS_FIND_INPUT, shouldAnimate: false, updateSearchScope: false, loop: state.loop,
    });
  }, [view, findReturn]);
}

/** ⌘F, the sidebar's searchPlugins, opens the find of `view` while it stands, wherever the focus is in the plugins view; Monaco focuses its
 * own field. The sidebar leaves the key while an item is open. Called after the look is applied, so a return sees the new hidden lines. */
export function useItemFind(view: View | undefined, props: ItemFind): void {
  useEffect(() => (view === undefined ? undefined : onShortcutKey([[true, 'searchPlugins']], () => void view.getAction('actions.find')?.run(), isSettingsClosed)), [view]);
  useHiddenMatches(view, props);
  useFindReturn(view, props);
}
