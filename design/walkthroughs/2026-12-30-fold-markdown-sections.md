# Fold markdown sections by heading: walkthrough

**Task:** OWJVKK6C-3 (no issue)
**Spec:** `design/specs/2026-12-30-fold-markdown-sections-design.md`
**Plan:** `design/plans/2026-12-30-fold-markdown-sections.md`
**Branch:** `hive/OWJVKK6C-3-fold-markdown-sections-by-head`

## What was built

In the markdown preview, every heading with content has a toggle in the left padding that hides its section, up to the next heading of the same
or a higher level. The folds are kept per file while the tab is open. In the editor, a `.md` file folds by heading from the gutter, beside the
nested lists and region markers Monaco already folded. Two rebindable shortcuts, `Cmd/Ctrl+Alt+Shift+[` and `]`, and two context menu items
fold and unfold every section in both.

### Files, in reading order

1. `src/types.ts`, `src/shortcut-registry.ts`, `src/shortcuts.ts`: the two operations and their new `markdown` scope; everything else hangs on these ids.
2. `src/ui/lib/rehype-fold.ts`: the pure rule of the preview, marking each heading's state and hiding what a closed one covers.
3. `src/ui/lib/preview-folds.ts`: where the folded ids live, per activity and file; `CenterGroup.tsx` and `use-file-opener.ts` drop them with the tab or the activity.
4. `src/ui/components/FoldHeading.tsx`, `DocMarkdown.tsx`, `MermaidDiagram.tsx`: the toggle, and `hidden` passed on to alerts and diagrams.
5. `src/ui/hooks/use-preview-folds.ts`: fold all, the keys, the focus, and unfolding what covers an anchor before scrolling to it.
6. `src/ui/components/PreviewPane.tsx`: the pane wired to the hook, with its context menu.
7. `src/ui/lib/markdown-folds.ts`: the line scanner that finds the editor's sections.
8. `src/ui/lib/monaco-markdown.ts`, `monaco-internals.d.ts`, `monaco.ts`: the folding provider, the editor's actions and its keys.
9. `src/ui/lib/gutter-marks.ts`, `src/ui/index.css`: a click on a changed line's fold control folds and opens no change peek; the change marks moved to the column's left edge.
10. `src/ui/i18n.ts`, `ShortcutsTab.tsx`: the copy in English and Portuguese, and the scope's title in Settings.

### Deviations from the plan

The plan and the spec now describe the code as built. Against their first version:

- `test/ui/ShortcutMapDialog.test.tsx` lists the section titles, so it gained `markdown`.
- A code fence opened on a list item's own line (`` 1. ```sh ``) is read as a fence. Without it, the headings after the list lost their folds.
- After a pick in the preview's context menu the focus goes to the document. The menu would give it back to an element the fold may have hidden, and the next fold key would do nothing.
- The heading scan takes one pass and returns at most 5,000 folds, Monaco's own limit. The first version was quadratic, and a crafted 1 MiB file would have frozen the window.
- `showFoldingControls`, the actions and the keys are set by `attachMarkdownFolding`, which `createEditor` calls, so they can be tested without loading Monaco's worker.

### Assumptions

Every decision marked `assumed` in the spec's `## Closed decisions` and in the plan's `## Self-review notes` was settled without a reply. The ones most worth a look:

- The shortcuts' defaults, and their new scope.
- Folds are not kept after the tab closes, after a reload, or when a tab moves to another window.
- Markdown editors always show their fold controls, not only on hover.

### Risks

- `computeRanges` is internal to Monaco 0.52.2. A Monaco upgrade can move it; the real-Monaco test in `monaco-markdown.test.tsx` fails if it does.
- The 4px limit between the change mark and the fold control is copied from Monaco's own folding code, and the tests check it only against a fake editor.
- The scanner is not a markdown parser: a heading inside a quote or a list item has no fold in the editor.

## Open findings

None.

## Done criteria not met

None known. The editor's gutter, the menus on screen and the toggle's position need the running app and are listed under "Manual checks". The app was not started in this delivery.

## Tests

The base branch moved twice after the code was finished, so there are three results. All the failures below were on a busy machine, and each file passes when run alone.

On the branch as it stands, rebased over the readable error toasts: lint, types and `tsc` passed, and so did the node tests of the shortcuts, frame keys, copy and editor install (143 passed). The rest of the node suite was not run again. Vitest: 4,579 passed, 6 skipped, 1 failed, and `test/ui/monaco-json.test.tsx` did not load real Monaco within its 10 seconds. The failed test is `a refused terminal's toast opens Settings on workspaces… (#1342)` in `test/ui/App.test.tsx`.

`pnpm test:affected` on the finished code, before any later rebase: exit 0. Lint and types passed; node 8,481 passed, 0 failed, 55 skipped; vitest 4,559 passed in 686 files.

`pnpm test:affected` after the first rebase, over the log level setting: exit 1, for one node test. Lint and types passed; node 8,483 passed, 1 failed, 55 skipped; vitest 4,565 passed in 687 files. The failure is `the folder appears only after success; a second install while one runs is a 409 (#780)` in `test/editor-install.test.ts`, which ran for 35 seconds on a machine busy with other suites. This change touches nothing it uses, and the file passes when run alone.

## Manual checks

Run `pnpm start` and open a long `.md` file of a worktree.

1. Preview: click the toggle beside `# Section 1`. Only the title stays, up to the next `#`. Click again: the section is back. The toggle sits in the left padding, level with the heading's first line, and no text moves.
2. Preview: fold a section, show another activity, come back: it is still folded. Close the tab and open the preview again: everything shows.
3. Preview: fold a section holding a mermaid diagram and an alert, then unfold it: both come back, and the diagram does not flash its code.
4. Preview: with everything folded, click a link to a heading inside a section: the sections over it open and the pane scrolls to it.
5. Editor: each heading with content has a fold control in the gutter. Click it: the section folds. A nested list and a `<!-- region -->` block still fold.
6. Editor: change a heading's line in a tracked file. The change bar sits at the left edge of its column. Click the fold control: it folds and no peek opens. Click the bar: the peek opens.
7. Both: `Cmd+Alt+Shift+[` and `]` on macOS (`Ctrl+Alt+Shift+[` and `]` elsewhere) fold and unfold every section, and so do the two items of the context menu.
8. Settings and the shortcut map list both shortcuts under `markdown`. Switch the language: the copy reads in English and in Portuguese.
