// One preview pane's folds: its file's entry of the store (preview-folds.ts), and what needs the rendered document: every heading with a
// toggle, and the sections that cover an anchor.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { onShortcutKey } from '@/lib/dock-layout';
import * as folds from '@/lib/preview-folds';

/** canFold: whether any heading has a toggle now. reveal: scrolls to an anchor, its sections unfolded first. */
export interface PreviewFolds {
  folded: ReadonlySet<string>; toggle(id: string): void; foldAll(): void; unfoldAll(): void; canFold(): boolean; reveal(anchor: string): void;
}

const HEADING = 'h1, h2, h3, h4, h5, h6';
const levelOf = (heading: Element): number => Number(heading.tagName.slice(1));

// The element of the document with that id or name, else the one the sanitizer prefixed: raw HTML's ids and names carry user-content- (#697).
// Compared as attributes, never put in a selector
function anchorIn(root: HTMLElement | null, id: string): Element | undefined {
  const elements = [...(root?.querySelectorAll('[id], [name]') ?? [])];
  const found = (attribute: string, value: string): Element | undefined => elements.find((element) => element.getAttribute(attribute) === value);
  return found('id', id) ?? found('name', id) ?? found('id', `user-content-${id}`) ?? found('name', `user-content-${id}`);
}

// The heading a node of the document is: itself, or the one FoldHeading wraps beside its toggle
function headingOf(element: Element): Element | null {
  if (element.matches(HEADING)) return element;
  return element.matches('[data-fold-row]') ? element.querySelector(HEADING) : null;
}

// The ids of the headings whose sections cover `target`. At each ancestor the walk goes back through the previous siblings and takes each
// heading above the last one taken. A target heading starts at its own level: the headings beside it cover nothing of it
function coveringIds(root: HTMLElement, target: Element): string[] {
  const own = target.closest(HEADING);
  const ids: string[] = [];
  for (let at: Element | null = own ?? target; at !== null && at !== root; at = at.parentElement) {
    if (at.matches('section[data-footnotes]')) return ids; // no section covers the footnotes
    let level = own !== null && headingOf(at) === own ? levelOf(own) : Number.POSITIVE_INFINITY;
    for (let before = at.previousElementSibling; before !== null; before = before.previousElementSibling) {
      const heading = headingOf(before);
      if (heading === null || levelOf(heading) >= level) continue;
      level = levelOf(heading);
      ids.push(heading.id);
    }
  }
  return ids;
}

export function usePreviewFolds(activityId: string, path: string, scroller: RefObject<HTMLElement | null>): PreviewFolds {
  const folded = useSyncExternalStore(folds.subscribe, () => folds.foldsOf(activityId, path));
  const pendingAnchor = useRef<string | undefined>(undefined);
  // After every render, once the DOM shows the folds: the anchor that waited for its sections, and the focus out of a section just hidden
  useLayoutEffect(() => {
    const root = scroller.current;
    const anchor = pendingAnchor.current;
    pendingAnchor.current = undefined;
    if (anchor !== undefined) anchorIn(root, anchor)?.scrollIntoView({ block: 'start' });
    const focused = document.activeElement;
    if (root !== null && focused !== null && root.contains(focused) && focused.closest('[hidden]') !== null) root.focus({ preventScroll: true });
  });
  const headingIds = useCallback((): string[] => [...(scroller.current?.querySelectorAll('[data-fold]') ?? [])].map((heading) => heading.id), [scroller]);
  const foldAll = useCallback(() => folds.foldAll(activityId, path, headingIds()), [activityId, path, headingIds]);
  const unfoldAll = useCallback(() => folds.unfoldAll(activityId, path), [activityId, path]);
  const reveal = useCallback((anchor: string): void => {
    const root = scroller.current;
    const target = anchorIn(root, anchor);
    if (root === null || target === undefined) return;
    const now = folds.foldsOf(activityId, path);
    const covering = coveringIds(root, target).filter((id) => now.has(id));
    if (covering.length === 0) {
      target.scrollIntoView({ block: 'start' });
      return;
    }
    pendingAnchor.current = anchor;
    folds.unfold(activityId, path, covering);
  }, [activityId, path, scroller]);
  return { folded, toggle: (id) => folds.toggle(activityId, path, id), foldAll, unfoldAll, canFold: () => headingIds().length > 0, reveal };
}

/** The fold keys of the shown pane, with the focus anywhere in its group: a click on its tab is enough. The pane never takes the focus. */
export function useFoldKeys(pane: RefObject<HTMLElement | null>, active: boolean, { foldAll, unfoldAll }: PreviewFolds): void {
  useEffect(() => {
    if (!active) return undefined;
    const isMine = (event: KeyboardEvent): boolean =>
      event.target instanceof Node && (pane.current?.closest('[data-center-group]') ?? pane.current)?.contains(event.target) === true;
    return onShortcutKey<() => void>([[foldAll, 'foldAll'], [unfoldAll, 'unfoldAll']], (run) => run(), isMine);
  }, [pane, active, foldAll, unfoldAll]);
}
