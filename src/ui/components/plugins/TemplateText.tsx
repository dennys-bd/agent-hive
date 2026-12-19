import type { editor, IRange } from 'monaco-editor';
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnnotationMargin } from '@/components/plugins/Annotations';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import type { Annotations, EditorAnnotation } from '@/hooks/use-annotations';
import { useItemFind } from '@/hooks/use-item-find';
import type { LineSelection } from '@/lib/assist-view';
import { t } from '@/i18n';
import { type Glyph, glyphsOf } from '@/lib/annotation-layout';
import { languageOf, loadMonaco } from '@/lib/editor-models';
import type { HiddenMatches } from '@/lib/hidden-matches';
import type { Severity } from '../../../template-lint';
import { type Chip, type Decoration, isMarkdown, type LineRange } from '@/lib/template-view';

type View = editor.IStandaloneCodeEditor;
/** A map click (decision 19): the line to put the cursor on; n changes on every click, so the same line twice reveals twice. #982: a map
 * chip's jump paints the line too. */
export interface Reveal { line: number; n: number; isJump?: boolean }
/** #982: a selection set from outside the text (the agent bar's × and hand-off): whole lines, or none to collapse it; n as Reveal's. */
export interface SelectCommand { lines?: LineSelection; n: number }
/** The open chip's popover (#322): the content of the chain's form at the chip of `line`; Esc and a click outside call onClose. */
export interface ChipPopover { line: number; content: ReactNode; onClose(): void }
/** #982: the margin's annotations plus the agent bar's entry point, which #981's "pedir ao agente" calls with a source line. */
export interface MarginAnnotations extends Annotations { passage(request: string, line: number): void }
export interface TemplateTextProps {
  modelKey: string; // a new key, a new model: the item, the file and the preview's workspace
  path: string; text: string; isReadOnly: boolean; fontFamily: string;
  hidden: readonly LineRange[]; decorations: readonly Decoration[]; chips: readonly Chip[]; reveal?: Reveal;
  onChange(text: string): void; onSave(): void;
  onChip?(line: number): void; // #322: opens the chain's popover
  popover?: ChipPopover;
  annotations?: MarginAnnotations; anchorOf?(line: number): number; // #327: the margin's annotations, each at the line the look shows it on
  isProposal?: boolean; // #331: the text is an agent's proposal look; only a flip swaps the model's text
  onSelection?(lines: LineSelection | undefined): void; // #331: the selection's lines, undefined when it is empty
  select?: SelectCommand; // #982: Monaco's selection, set once per n; Monaco's own event then reports it through onSelection
  onCaret?(line: number): void; // #492: the caret's line, for the map to raise its block
  isMarginOpen?: boolean; // #980: the view's switch, open when absent; closed, no column and a dot per annotated line in the glyph margin
  onDot?(annotation: EditorAnnotation): void; // #980: a click on a dot, with its line's first annotation
  onFind?(matches: HiddenMatches | undefined): void; // #1233: the open find's matches in hidden lines
  findReturn?: number; // #1233: bumped after a mode switch, so an open find takes the focus back
}

const SAME_LINE = (line: number): number => line;

const HIDDEN_SOURCE = 'hive.template'; // Monaco merges hidden areas per source: the folding contribution keeps its own
const LAST_COLUMN = Number.MAX_SAFE_INTEGER; // Monaco clamps a decoration's range to its line

const toRange = ({ from, to }: LineRange) => ({ startLineNumber: from, startColumn: 1, endLineNumber: to, endColumn: 1 });
// #331: a selection's whole lines, as a request to the agent sends them; one ending at a line's first column does not hold that line
function selectedLines(selection: IRange): LineSelection | undefined {
  const { startLineNumber, startColumn, endLineNumber, endColumn } = selection;
  if (startLineNumber === endLineNumber && startColumn === endColumn) return undefined;
  return { startLine: startLineNumber, endLine: endColumn === 1 && endLineNumber > startLineNumber ? endLineNumber - 1 : endLineNumber };
}
// #982: from the first column of the first line to the last column of the last. Lines past the end are clamped: a caller's line may be
// stale after an edit, and Monaco's getLineMaxColumn throws on a line the model does not have
function wholeLines(view: View, { startLine, endLine }: LineSelection): IRange {
  const model = view.getModel();
  const end = Math.min(Math.max(endLine, 1), model?.getLineCount() ?? 1);
  return { startLineNumber: Math.min(Math.max(startLine, 1), end), startColumn: 1, endLineNumber: end, endColumn: model?.getLineMaxColumn(end) ?? 1 };
}
// #982: no lines collapses the selection to its start, so Monaco reports none and the bar's chip goes
function collapsed(view: View): IRange {
  const at = view.getSelection();
  const line = at?.startLineNumber ?? 1;
  const column = at?.startColumn ?? 1;
  return { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column };
}
// #982: a jump paints its line until the caret moves or the text changes; it is painted after the reveal's own move, so that move does not
// clear it
function paintJump(view: View, line: number): () => void {
  const paint = view.createDecorationsCollection([{ range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 }, options: { isWholeLine: true, className: 'template-jump' } }]);
  const unpaint = (): void => { paint.clear(); moving.dispose(); typing.dispose(); };
  const moving = view.onDidChangeCursorPosition(unpaint);
  const typing = view.onDidChangeModelContent(unpaint);
  return unpaint;
}
function toDecoration(d: Decoration): editor.IModelDeltaDecoration {
  const range = { startLineNumber: d.line, startColumn: d.from ?? 1, endLineNumber: d.line, endColumn: d.to ?? LAST_COLUMN };
  return { range, options: d.isBackground === true ? { isWholeLine: true, className: d.className } : { inlineClassName: d.className } };
}
const NO_MARKS: readonly EditorAnnotation[] = [];
const NO_GLYPHS: readonly Glyph[] = [];
const GLYPH: Record<Severity, string> = { red: 'template-glyph-red', yellow: 'template-glyph-yellow' }; // index.css
// #980: a dot in the glyph margin, left of the numbers; useLook asks for its column (#1233), open or closed, so the text keeps its width
const toGlyph = ({ line, severity }: Glyph): editor.IModelDeltaDecoration => ({
  range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 }, options: { glyphMarginClassName: GLYPH[severity] },
});
// #980: dots stand only while the margin is closed, at the line a card would sit on; a click gives that line's first annotation
function dotAt({ isMarginOpen = true, annotations, anchorOf = SAME_LINE, onDot }: TemplateTextProps, line: number): void {
  if (isMarginOpen) return;
  const annotation = annotations?.list.find((a) => anchorOf(a.line) === line);
  if (annotation !== undefined) onDot?.(annotation);
}

// The editor over a model of its own, made per modelKey and disposed with it: the buffer is useItemEditor's, the model only shows it. The
// latest props reach Monaco's listeners through a ref
function useTemplateEditor(host: RefObject<HTMLDivElement | null>, props: TemplateTextProps): { view: View | undefined; lineHeight: number; wordSeparators: string } {
  const [view, setView] = useState<View>();
  const [lineHeight, setLineHeight] = useState(0);
  const [wordSeparators, setWordSeparators] = useState('');
  const latest = useRef(props);
  useEffect(() => { latest.current = props; });
  const { modelKey, path } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: modelKey is not read inside, but a new key must rebuild the model
  useEffect(() => {
    const element = host.current;
    if (element === null) return undefined;
    let live = true;
    let dispose = (): void => undefined;
    void loadMonaco().then(({ createEditor, monaco }) => {
      if (!live) return;
      const language = isMarkdown(path) ? 'markdown' : languageOf(monaco.languages.getLanguages(), path);
      const model = monaco.editor.createModel(latest.current.text, language);
      const save = (): void => latest.current.onSave(); // no formatter here: ⌥⌘S saves the same way
      const open = createEditor(element, model, { fontFamily: latest.current.fontFamily, onSave: save, onSaveUnformatted: save });
      // a text the props gave is not reported back as an edit
      const typing = model.onDidChangeContent(() => { if (model.getValue() !== latest.current.text) latest.current.onChange(model.getValue()); });
      const selecting = open.editor.onDidChangeCursorSelection(({ selection }) => latest.current.onSelection?.(selectedLines(selection)));
      const clicking = open.editor.onMouseDown(({ target }) => {
        if (target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) dotAt(latest.current, target.position?.lineNumber ?? 0);
      });
      setLineHeight(open.editor.getOption(monaco.editor.EditorOption.lineHeight)); // #980: an open card that grows upward ends at its line's bottom
      setWordSeparators(open.editor.getOption(monaco.editor.EditorOption.wordSeparators)); // #1233: what the find's whole word reads
      setView(open.editor);
      dispose = () => { typing.dispose(); selecting.dispose(); clicking.dispose(); open.dispose(); model.dispose(); };
    });
    return () => { live = false; dispose(); setView(undefined); };
  }, [host, modelKey, path]);
  return { view, lineHeight, wordSeparators };
}

// What the props say Monaco shows: the text, read-only and the font, the hidden lines, the marks, and the cursor of a map click
function useLook(view: View | undefined, { text, isProposal = false, isReadOnly, fontFamily, hidden, decorations, reveal }: TemplateTextProps, glyphs: readonly Glyph[]): void {
  // #331: a swap into or out of a proposal sets the value, which clears the undo stack, so ⌘Z after a discard cannot bring the proposal back
  // into the buffer; any other text is a move, one undoable edit. setValue's content event stays quiet: the latest text prop is the new text
  const shownProposal = useRef(isProposal);
  useEffect(() => {
    const model = view?.getModel();
    if (!model) return;
    const isSwap = shownProposal.current !== isProposal;
    shownProposal.current = isProposal;
    if (model.getValue() === text) return;
    if (isSwap) {
      const kept = view?.saveViewState(); // setValue resets the cursor and the scroll
      model.setValue(text);
      if (kept) view?.restoreViewState(kept);
    }
    else model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
  }, [view, text, isProposal]);
  useEffect(() => { view?.updateOptions({ readOnly: isReadOnly, fontFamily, glyphMargin: true }); }, [view, isReadOnly, fontFamily]);
  useEffect(() => { view?.setHiddenAreas(hidden.map(toRange), HIDDEN_SOURCE); }, [view, hidden]);
  useEffect(() => {
    if (view === undefined) return undefined;
    const marks = view.createDecorationsCollection();
    marks.set([...decorations.map(toDecoration), ...glyphs.map(toGlyph)]);
    return () => marks.clear();
  }, [view, decorations, glyphs]);
  useReveal(view, reveal);
}

// A reveal is one click: a view rebuilt for another "view as" must not replay the last one on lines of the old look. #982: a jump's paint
// goes with the next reveal and with its view
function useReveal(view: View | undefined, reveal: Reveal | undefined): void {
  const applied = useRef<number>(undefined);
  const unpaint = useRef<() => void>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: view is a trigger, not read inside: a new view drops the old one's paint
  useEffect(() => () => { unpaint.current?.(); unpaint.current = undefined; }, [view]);
  useEffect(() => {
    if (view === undefined || reveal === undefined || applied.current === reveal.n) return;
    applied.current = reveal.n;
    unpaint.current?.();
    view.setPosition({ lineNumber: reveal.line, column: 1 });
    view.revealLineInCenter(reveal.line);
    view.focus();
    unpaint.current = reveal.isJump === true ? paintJump(view, reveal.line) : undefined;
  }, [view, reveal]);
}

// #982: a selection set from outside, once per n, as a reveal is
function useSelect(view: View | undefined, select: SelectCommand | undefined): void {
  const applied = useRef<number>(undefined);
  useEffect(() => {
    if (view === undefined || select === undefined || applied.current === select.n) return;
    applied.current = select.n;
    view.setSelection(select.lines === undefined ? collapsed(view) : wholeLines(view, select.lines));
  }, [view, select]);
}

function useScrollTop(view: View | undefined): number {
  const [top, setTop] = useState(0);
  useEffect(() => {
    if (view === undefined) return undefined;
    setTop(view.getScrollTop());
    const scrolling = view.onDidScrollChange((event) => setTop(event.scrollTop));
    return () => scrolling.dispose();
  }, [view]);
  return top;
}

// The latest onCaret through a ref: the listener lives as long as the view, the callback changes every render
function useCaret(view: View | undefined, onCaret: TemplateTextProps['onCaret']): void {
  const latest = useRef(onCaret);
  useEffect(() => { latest.current = onCaret; });
  useEffect(() => {
    if (view === undefined) return undefined;
    const moving = view.onDidChangeCursorPosition(({ position }) => latest.current?.(position.lineNumber));
    return () => moving.dispose();
  }, [view]);
}

// #980: the margin column's height, in state, so the render that mounts the column (a dot reopening the margin with its card open) re-renders
// once it is known, and a resize re-places an open card. A callback ref, since the column mounts and unmounts with the switch
function useColumnHeight(): [(element: HTMLDivElement | null) => void, number] {
  const [height, setHeight] = useState(0);
  const observer = useRef<ResizeObserver>(undefined);
  const ref = useCallback((element: HTMLDivElement | null): void => {
    observer.current?.disconnect();
    observer.current = undefined;
    if (element === null) return;
    setHeight(element.clientHeight);
    observer.current = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.current.observe(element);
  }, []);
  return [ref, height];
}

// The conditions column (#319): each chip at its marker's line as the text scrolls; the open one anchors its popover, upward (#322, decision 13)
interface ChipsProps { chips: readonly Chip[]; topOf(line: number): number; onChip?(line: number): void; popover?: ChipPopover }

function Chips({ chips, topOf, onChip, popover }: ChipsProps) {
  const openChip = useRef<HTMLButtonElement>(null);
  if (chips.length === 0) return null;
  const close = (): void => { openChip.current?.focus(); popover?.onClose(); }; // the content unmounts with the focus in it: it goes back to the chip
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring a border and a legend; the group only names the chips column
    <div role="group" aria-label={t('plugins.editor.conditions')}>
      {chips.map((chip) => {
        if (chip.isNote) return <span key={chip.line} style={{ top: topOf(chip.line) }} className="absolute left-2 max-w-[214px] truncate px-2 text-muted-foreground text-xs">{chip.label}</span>;
        const isOpen = popover?.line === chip.line;
        // Every chip sits under a Popover, open or not, so opening one keeps its button (and its focus) instead of remounting it
        return (
          <Popover key={chip.line} open={isOpen} onOpenChange={(next) => { if (!next) close(); }}>
            <PopoverAnchor asChild>
              <button
                ref={isOpen ? openChip : undefined} type="button" onClick={() => (isOpen ? close() : onChip?.(chip.line))} style={{ top: topOf(chip.line) }}
                className="absolute left-2 max-w-[214px] truncate rounded-[5px] border px-2 text-muted-foreground text-xs hover:bg-accent"
              >
                {chip.label}
              </button>
            </PopoverAnchor>
            {isOpen && <PopoverContent side="top" align="end" aria-label={t('plugins.chain.popover')} className="w-[340px] p-3"
                // the open chip toggles it: its pointerdown is no outside click, or the click after it would reopen what Radix just closed
                onPointerDownOutside={(event) => { if (openChip.current?.contains(event.target as Node)) event.preventDefault(); }}
              >{popover.content}</PopoverContent>}
          </Popover>
        );
      })}
    </div>
  );
}

/** The skill editor's text (#319, handoff 11b): the buffer in Monaco with the look SkillEditor computed, ⌘S through Monaco's own save action
 * as EditorPane binds it, and the margin beside it: each condition chip at its marker's line and, #327, each annotation's card or note at its
 * line, as the text scrolls. #980: the switch closes the column; closed, each annotated line keeps a dot in the glyph margin, and a click on
 * one calls onDot. */
export function TemplateText(props: TemplateTextProps) {
  const host = useRef<HTMLDivElement>(null);
  const [column, columnHeight] = useColumnHeight();
  const { view, lineHeight, wordSeparators } = useTemplateEditor(host, props);
  const { chips, onChip, popover, annotations, anchorOf = SAME_LINE, isReadOnly, isMarginOpen = true } = props;
  const marks = annotations?.list ?? NO_MARKS;
  const glyphs = useMemo(() => (isMarginOpen ? NO_GLYPHS : glyphsOf(marks, anchorOf)), [isMarginOpen, marks, anchorOf]);
  useLook(view, props, glyphs);
  useCaret(view, props.onCaret);
  useSelect(view, props.select);
  useItemFind(view, { hidden: props.hidden, wordSeparators, onFind: props.onFind, findReturn: props.findReturn });
  const scrollTop = useScrollTop(view);
  const topOf = (line: number): number => (view?.getTopForLineNumber(line) ?? 0) - scrollTop;
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={host} className="min-h-0 min-w-0 flex-1" />
      {isMarginOpen && (chips.length > 0 || marks.length > 0) && (
        <div ref={column} className="relative w-[230px] shrink-0 overflow-hidden border-l">
          <Chips chips={chips} topOf={topOf} onChip={onChip} popover={popover} />
          {annotations && marks.length > 0 && (
            <AnnotationMargin annotations={annotations} canFix={!isReadOnly} tops={marks.map((a) => topOf(anchorOf(a.line)))} chipTops={chips.map((chip) => topOf(chip.line))}
              lineHeight={lineHeight} columnHeight={columnHeight}
            />
          )}
        </div>
      )}
    </div>
  );
}
