# Fold markdown sections by heading in the preview and the editor: design

Task: OWJVKK6C-3.
Extends: the markdown preview (#697, `PreviewPane.tsx`, `DocMarkdown.tsx`), the editor pane (#717, `src/ui/lib/monaco.ts`), its change marks
(#668, `gutter-marks.ts`) and the shortcut registry (#449, #585). None of those specs is in this repository; this one describes only the
delta against the code as it is.

## Problem

A long markdown document cannot be folded by heading. The preview has no folding at all. In the editor, Monaco 0.52.2 has folding on, but its
markdown language gives only indentation folding and `<!-- region -->` markers, so a heading has no fold control.

## Approach

- **Preview:** a last rehype plugin marks each heading with its fold state and sets `hidden` on the siblings its section covers. A heading
  component draws the toggle. The folded headings live in a module store, keyed by activity and path, dropped when the preview tab closes.
- **Editor:** a folding range provider for `markdown` gives one range per heading section, beside the ranges Monaco gives today.
- **Both:** two new rebindable shortcuts, `foldAll` and `unfoldAll`, in a new scope, and two context menu items.

Rejected: wrapping each section's body in an element (editing a heading re-parents its blocks and remounts every mermaid diagram in them), and
hiding nodes in the DOM after render (React and the effect would both own the attribute).

## Closed decisions

`assumed`: nobody was available to answer, so it was settled from the task and the code.

| # | Decision | Choice | Reason | Source |
|---|---|---|---|---|
| 1 | What a fold hides | Everything after the heading up to the next heading of the same or a higher level | The task's rule | task |
| 2 | How long the preview's fold state lasts | Per activity and file, while the tab is open. It survives another tab or activity being shown, although the pane unmounts then | The task's rule; the pane's own state would be lost on an activity switch | task |
| 3 | Heading folding in Monaco | A provider is needed | Checked: `basic-languages/markdown/markdown.js` declares only region markers | task |
| 4 | Headings that get a toggle | Every heading with something under it. A heading directly followed by one of the same or a higher level, or by the end, gets none | A toggle that hides nothing looks broken; Monaco cannot fold an empty range either | assumed |
| 5 | Headings inside a quote, a list item, `<details>` or a raw HTML block | They fold their own following siblings, inside that container only | A section cannot hide part of its container's parent. A heading alone in `<div align="center">` therefore has no toggle | assumed |
| 6 | The footnotes section | Never folded with the last heading, and its own screen-reader-only heading has no toggle | It belongs to the whole document | assumed |
| 7 | Fold key in the preview | The heading's `id` (the slug, prefixed by the sanitizer) | It survives edits elsewhere in the text. Renaming a heading unfolds it; two raw HTML headings with the same id fold together | assumed |
| 8 | Nested folds | Folding a section keeps the state of the headings inside it; unfolding it shows them as they were | What Monaco does | assumed |
| 9 | A link to an anchor inside a folded section | Unfolds every section that covers the target, then scrolls | Otherwise the link silently does nothing | assumed |
| 10 | A file renamed, a tab closed, a tab moved to another window | Renamed: the folds follow the path. Closed or moved: they are dropped | A moved preview carries nothing today and re-reads its file; carrying folds would change the payload main validates | assumed |
| 11 | Editor folds across an activity switch | Unchanged: lost, as the cursor and scroll are | The task asks for persistence only in the preview | assumed |
| 12 | Monaco's present markdown folding | Kept, merged with the heading ranges | Monaco uses its indentation provider only when every registered provider answers null, so a heading-only provider would remove list and region folding | assumed |
| 13 | Heading detection in the editor | A line scanner, no parser | No markdown parser is a direct dependency and this does not justify one | assumed |
| 14 | Gutter controls | Always visible for markdown (`showFoldingControls: 'always'`); other languages keep Monaco's hover | "The gutter shows its controls for `.md`" | assumed |
| 15 | Shortcuts | `CmdOrCtrl+Alt+Shift+[` folds all, `CmdOrCtrl+Alt+Shift+]` unfolds all, on every platform, rebindable | Monaco's own chords start with ⌘K, which on macOS is the Hive's `clear` and never reaches Monaco. The new keys sit beside Monaco's fold keys and collide with nothing. Off macOS a plain Ctrl+Alt is AltGr | assumed |
| 16 | Shortcut scope | A new scope, `markdown`, acting only with the focus in a markdown editor or a preview's group | An `activities` key would act in a terminal and be taken from draw.io's frame, where it means nothing | assumed |
| 17 | Where the editor half applies | Every editor made by `createEditor` over a markdown model: the file, untitled and plugins editors. The diff editor has none | They share `createEditor`; Monaco turns folding off in a diff editor | assumed |
| 18 | A click on the fold control of a changed line | Folds only; the change bar on that line still opens the peek | Today both listeners act on the same click, and changed headings would make that common | assumed |

## Configuration

No new key. `shortcuts` in `hive.config.json` accepts two more ids, `foldAll` and `unfoldAll`, with the existing validation and messages
(`shortcutBinding`, `shortcutTwice`, `shortcutReserved`, `shortcutFixed`).

## Types

- `src/types.ts`: `OperationId` gains `'foldAll' | 'unfoldAll'`.
- `src/shortcut-registry.ts`: `SHORTCUT_SCOPES` gains `'markdown'`, right after `'search'`.
- `src/ui/lib/rehype-fold.ts`: `FoldOptions { folded: ReadonlySet<string> }`.
- `src/ui/lib/markdown-folds.ts`: `LineFold { start: number; end: number }`, 1-based and inclusive, as Monaco's `FoldingRange`.
- `DocMarkdownProps` gains `folded: ReadonlySet<string>` and `onToggleFold(id: string): void`.
- `MermaidDiagram`'s props gain `hidden?: boolean`.

## Behaviour per file

### Preview

**`src/ui/lib/rehype-fold.ts` (new).** A pure rehype plugin returning a new tree.

- It handles the children of every element and of the root. For each `h1` to `h6`, the section is the following siblings up to the first
  heading of the same or a higher level, a `section` with `dataFootnotes`, or the end.
- A section with an element or non-blank text gives its heading `dataFold`: `open` or `closed`, the latter when its id is in `folded`.
- Every node covered by a closed heading gets `hidden: true`. A non-blank text node is wrapped in a hidden `span`; blank text is left alone.
- A heading with the class `sr-only` is ignored.
- It runs last, after the sanitizer and KaTeX, so the sanitizer's schema does not change and document HTML cannot set `dataFold`.
- No new dependency: the node types come from what `react-markdown` already exposes (`ExtraProps['node']`), as `HastElement` does today.

**`src/ui/components/FoldHeading.tsx` (new).** The component for `h1` to `h6`.

- Without `dataFold` it renders the plain heading, `hidden` included.
- With it, a `relative` wrapper `div` holds the toggle and then the heading, and `hidden` goes on the wrapper. The heading keeps its id and
  its accessible name, because the button is its sibling and not its child.
- The toggle is a `button` with `aria-expanded`, `aria-labelledby` naming the heading's id, and the title `preview.fold` or
  `preview.unfold`. It shows lucide's `ChevronDownIcon` when open and `ChevronRightIcon` when closed, 16px, always visible, in
  `text-muted-foreground` and `text-foreground` on hover, with the usual focus ring. It sits in the pane's left padding, so no text moves.

**`src/ui/components/DocMarkdown.tsx`.**

- `rehypeFold` is added after `rehypeKatex`, with the `folded` prop.
- `componentsFor` maps `h1` to `h6` to `FoldHeading`. `onToggleFold` is read through a ref, as `onLink` is, so the components object is still
  built once and no diagram remounts (#906).
- The `pre` and `aside` components pass `hidden` on: `MermaidDiagram` sets it on its root in each of its states, `AlertAside` on its `aside`.

**`src/ui/lib/preview-folds.ts` (new).** The store: a module `Map` from `<activity id>:<path>` to an immutable `ReadonlySet` of heading ids.

- `foldsOf` returns one shared empty set for an unknown file, so `useSyncExternalStore` sees a stable value.
- `toggle`, `foldAll(ids)`, `unfold(ids)`, `unfoldAll`, `forget(activityId, path)` and `forgetExcept(liveIds)` replace the set and notify.
- It subscribes once to `models.onRenamed` and re-keys through `renamedPath`, so a renamed folder moves the files under it too.

**`src/ui/components/PreviewPane.tsx`.** The fold hooks go to `src/ui/hooks/use-preview-folds.ts` if the file would pass 400 lines or one of
its functions 50.

- It reads the store and passes `folded` and `onToggleFold` down.
- Fold all takes the ids of every heading with a toggle now in the document, nested ones included. Sections added later start open.
- If fold all hides the focused element, the focus moves to the scroller, so the next key still works. A pick in the context menu
  moves it there too, since the menu would give it back to an element that may just have been hidden.
- The scroller gets `tabIndex={0}` with an inset focus ring, so a click in the document gives it the focus.
- `onShortcutKey` handles `foldAll` and `unfoldAll`, accepting a key only while the pane is `active` and the event's target is inside its
  `[data-center-group]` (the pane itself when it has none). A click on the preview's tab is therefore enough. The pane never takes the
  focus by itself.
- A `ContextMenu` around the scroller offers the two items, each with its `KeyHint`. They are disabled when no heading has a toggle.
- Anchors: before scrolling, `scrollTo` collects the headings covering the target, walking from the target up to the scroller.
  - At each ancestor it goes back through the previous siblings, taking each heading of a strictly higher level (a smaller number) than the
    last one taken there. A `FoldHeading` wrapper counts as its heading, and the toggle inside it is skipped.
  - Each ancestor starts with no level, so the nearest heading before it is taken whatever its level. The exception is a target that is a
    heading or sits inside one: that heading's own level is the start, so a link to `## B` never unfolds a preceding `## A` or `###`.
  - The footnotes section starts nothing: from it or from inside it, no heading outside it is taken (decision 6).
  - Folded headings among those taken are unfolded, and the scroll runs in a layout effect after that render. With none folded it scrolls at
    once, as today. A pending anchor from another preview takes the same path.

**`src/ui/components/CenterGroup.tsx`.** `dropBuffer`, which a tab's close and its move to or from a window already call, forgets a `preview`
tab's folds before its early return for tabs with no buffer.

**`src/ui/hooks/use-file-opener.ts`.** `forgetExcept` runs beside `models.closeExcept`, for deleted activities.

### Editor

**`src/ui/lib/markdown-folds.ts` (new).** Pure, no Monaco import.

- `headingFolds(lines)`: a fold from each heading's line to the line before the next heading of the same or a higher level, or the last line.
  One with no non-blank line under the heading is left out.
- It reads ATX headings (up to three spaces, one to six `#`, then a space, a tab or the end) and setext ones (`===` or `---` under a
  paragraph line). A setext fold starts at the text line above the underline.
- It skips fenced code (backticks or tildes, closed by a fence of the same character at least as long), HTML comments, and a front matter
  block opened by `---` on line 1. An opening `---` with no closing one is not front matter. A fence may open on its list item's own line, and
  then closes at any indent.
- It scans in one pass and returns at most 5,000 folds, Monaco's own limit, so a file with a heading on every line does not block the window.
- A `---` counts as an underline only below a plain paragraph line: not a blank, heading, list, quote or table line.
- Headings inside quotes and list items are not read. A `ponytail:` comment names these limits and a real parser as the way past them.
- `mergeFolds(headings, others)`: the headings first, then every other range that nests with them. One that partially overlaps a heading
  section, at either edge, is dropped, since Monaco needs ranges that nest. On an equal start line the heading's wins.

**`src/ui/lib/monaco-markdown.ts` (new).** `registerMarkdownFolding(languages)` registers the provider for `markdown`. It merges `headingFolds`
with the ranges of Monaco's own `computeRanges` (`contrib/folding/browser/indentRangeProvider.js`), called with the two region markers of
Monaco's markdown language. That internal function is declared in `src/ui/monaco-internals.d.ts`, as the line diff already is.

**`src/ui/lib/monaco.ts`.**

- It calls `registerMarkdownFolding(monaco.languages)` once at setup.
- `createEditor` calls `attachMarkdownFolding(editor, host)` of `monaco-markdown.ts`, which does the rest, and undoes its keys on dispose.
- It sets `showFoldingControls: 'always'` for a markdown model and the default otherwise. Folding itself is on by default.
- It adds two actions, `hive.foldAll` and `hive.unfoldAll`, with the precondition `editorLangId == markdown` and their own context
  menu group. They run Monaco's `editor.foldAll` and `editor.unfoldAll`. Labels are read when the editor is created.
- It listens through `onShortcutKey` for the two shortcuts, accepting a key only when its target is inside the host and the model
  is markdown. The listener goes with the editor's dispose. Monaco's own chords stay where they already work.

**`src/ui/lib/gutter-marks.ts` and `src/ui/index.css`.** Monaco folds on a click 4px or more into the line decorations column.

- On a line with a fold control (a `.codicon-folding-*` element in the clicked line's margin), a click from 4px on no longer opens the peek.
  On any other line the whole column still does.
- The change bar and the deletion triangle move from `left: 3px` to `left: 0`, so the bar sits inside the part that opens the peek.

### Shortcuts

- **`src/shortcut-registry.ts`:** two rows after the search ones, `both('CmdOrCtrl+Alt+Shift+[')` and `both('CmdOrCtrl+Alt+Shift+]')`, scope
  `markdown`, so `inTerminal` is false and `frame-keys.ts` does not forward them.
- **`src/shortcuts.ts`:** `scopesMeet` makes `markdown` meet `activities` and `plugins`, the views its editors sit in, as `files` meets
  `activities`.
- **`src/ui/components/settings/ShortcutsTab.tsx`:** `SCOPE_KEY` gains the scope. The shortcut map dialog follows the registry.

### Copy (`src/ui/i18n.ts`)

| Key | English | Portuguese |
|---|---|---|
| `preview.fold` | fold section | recolher seção |
| `preview.unfold` | unfold section | expandir seção |
| `shortcuts.foldAll` | fold all sections | recolher todas as seções |
| `shortcuts.unfoldAll` | unfold all sections | expandir todas as seções |
| `shortcuts.scope.markdown` | markdown | markdown |

Both context menus use the two `shortcuts.*` labels.

## Error handling

There is no I/O. The provider and the plugin are total: any text gives a list or a tree, possibly with no fold. A stored id that no longer
exists in the document has no effect.

## Design references

None. The task has no mockup and the design system file is not in this repository. The screens follow the existing tokens and
`src/ui/components/ui/context-menu.tsx`.

## Tests

Node (`test/`):

- The registry lists the `markdown` scope after `search` with the two rows, their defaults and `inTerminal` false.
- The defaults collide with nothing on either platform; a rebind meets a global, an `activities` and a `plugins` key, and not a flow key.
- `frame-keys` does not forward the two keys.

Vitest (`test/ui/`):

- `rehype-fold`: a closed `#` hides its `##` and body up to the next `#`; a closed `##` stops at the next `##` or `#`; a skipped level (`#`
  then `###`) works; an empty section has no `dataFold`; footnotes stay visible; a heading in a quote folds only inside it; loose text hides.
- `DocMarkdown`: the toggle is a button named by its heading, with `aria-expanded`; the heading's accessible name is unchanged; an alert and a
  mermaid diagram in a closed section are hidden; the diagram's element is the same after folding and unfolding.
- `PreviewPane`: a click folds and a second one unfolds; the state survives an unmount and is gone after `dropBuffer`; it is kept per file and
  follows a rename; a nested fold comes back as it was.
- `PreviewPane`: fold all and unfold all work by key and by menu; the key does nothing in an inactive pane or with the focus in another group.
- `PreviewPane`: a link to an anchor in a folded section unfolds it and scrolls, from the same preview and from another one. A link to a
  heading leaves a folded previous sibling folded, and a link into the footnotes unfolds nothing.
- `markdown-folds`: ATX and setext levels, a `#` in a fence, comment or front matter, a `---` rule after a blank line, the last section
  reaching the last line, an empty section, an unclosed `---` on line 1, and `mergeFolds` dropping a range that
  partially overlaps at either edge.
- `monaco-markdown`, against the real Monaco as `monaco-json.test.tsx` does: the provider returns heading, nested list and region ranges.
- `gutter-marks`: on a line with a fold control, a click at 4px or more opens no peek and one below 4px does; other lines are unchanged. The
  Monaco fake's gutter click gains the offset and the element.
- Every new key exists in both languages.

## Done

- `pnpm test:affected` is green.
- In a markdown preview, clicking a heading's toggle leaves only the title; clicking it again shows the section. `# Section 1` hides
  everything up to the next `#`.
- With a section folded, showing another activity and coming back keeps it folded. Closing the tab and opening the preview again shows
  everything.
- In the editor, a `.md` file shows a fold control beside each heading with content, and clicking it folds that section. Nested lists and
  region markers still fold.
- Clicking the control of a changed heading folds it and opens no peek.
- ⌥⇧⌘[ and ⌥⇧⌘] on macOS (Ctrl+Alt+Shift+[ and ] elsewhere) fold and unfold every section in both, and so do both context menus.
- Settings and the shortcut map list the two shortcuts. All the new copy reads in English and in Portuguese.

## Out of scope

- Keeping folds after the tab closes, after a reload, or when a tab moves to another window.
- Keeping the editor's folds across an activity switch.
- Syncing folds between the editor and the preview of one file.
- Folding in issue and PR bodies (`IssueMarkdown`), in the diff editor, or of code blocks and lists in the preview.
- Fold all as a command in the search, or for languages other than markdown.
