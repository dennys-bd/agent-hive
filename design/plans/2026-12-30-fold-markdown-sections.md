# Fold Markdown Sections Implementation Plan

> **For agentic workers:** implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking; every task ends with `pnpm test:affected` green and a commit.

**Goal:** Fold a markdown document's sections by heading, in the preview and in the editor, one at a time or all at once.

**Architecture:** In the preview, a last rehype plugin marks each heading with its fold state and hides the siblings its section covers; a heading component draws the toggle, and a module store keeps the folded ids per activity and file. In the editor, a Monaco folding range provider merges heading ranges, found by a pure line scanner, with Monaco's own indentation and region ranges. Both share two rebindable shortcuts in a new `markdown` scope.

**Tech Stack:** TypeScript strict, React 19, react-markdown 10 (rehype), Monaco 0.52.2, Radix context menu, Tailwind 4, `node:test`, vitest with Testing Library.

**Spec:** `design/specs/2026-12-30-fold-markdown-sections-design.md`

## Global Constraints

- Test command, green before every commit: `pnpm test:affected`.
- Node 24, pnpm, TypeScript strict, no `any`. In files the root `tsconfig.json` compiles, every relative import ends in `.js`; UI-only files import through `@/` as their neighbours do.
- No new runtime dependency.
- Files under 400 lines, functions under 50 lines. Code comments in English, and they say why, not what.
- New objects instead of mutation in stores and trees.
- Every new UI string exists in English and Portuguese in `src/ui/i18n.ts`, and is agent-neutral.
- Colour only from the tokens; colour is for status, so the toggle is `text-muted-foreground`, `text-foreground` on hover.
- No absolute home path, account name or token in code, tests or logs.
- Defaults: `CmdOrCtrl+Alt+Shift+[` folds all, `CmdOrCtrl+Alt+Shift+]` unfolds all, on every platform.
- Conventional commits, no `Co-Authored-By`, no `Claude-Session` trailer.
- Never create or edit anything under `docs/`; it does not exist here. Never call `gh`.

## File map

| File | Change |
|---|---|
| `src/types.ts` | modified — `OperationId` gains `foldAll` and `unfoldAll` (Task 1) |
| `src/shortcut-registry.ts` | modified — the `markdown` scope and its two rows (Task 1) |
| `src/shortcuts.ts` | modified — `scopesMeet` for the `markdown` scope (Task 1) |
| `src/ui/components/settings/ShortcutsTab.tsx` | modified — `SCOPE_KEY` gains the scope (Task 1) |
| `src/ui/i18n.ts` | modified — shortcut copy (Task 1), toggle copy (Task 4) |
| `src/ui/lib/rehype-fold.ts` | new — the pure rehype plugin (Task 2) |
| `tsconfig.json` | modified — UI-only modules left to `src/ui/tsconfig.json` (Tasks 2, 3, 7) |
| `src/ui/lib/preview-folds.ts` | new — the store of folded headings (Task 3) |
| `src/ui/components/CenterGroup.tsx` | modified — `dropBuffer` forgets a preview's folds (Task 3) |
| `src/ui/hooks/use-file-opener.ts` | modified — a deleted activity's folds go (Task 3) |
| `src/ui/components/FoldHeading.tsx` | new — a heading and its toggle (Task 4) |
| `src/ui/components/DocMarkdown.tsx` | modified — the plugin, the headings, `hidden` passed on (Task 4) |
| `src/ui/components/MermaidDiagram.tsx` | modified — `hidden` prop (Task 4) |
| `src/ui/hooks/use-preview-folds.ts` | new — the pane's folds (Task 4), all, keys and anchors (Task 5) |
| `src/ui/components/PreviewPane.tsx` | modified — toggles (Task 4), menu, keys and anchors (Task 5) |
| `src/ui/lib/markdown-folds.ts` | new — the heading scanner and the merge (Task 6) |
| `src/ui/lib/monaco-markdown.ts` | new — the provider, the editor's actions and keys (Task 7) |
| `src/ui/monaco-internals.d.ts` | modified — declares `computeRanges` (Task 7) |
| `src/ui/lib/monaco.ts` | modified — registers and attaches the folding (Task 7) |
| `src/ui/lib/gutter-marks.ts` | modified — a click on a fold control opens no peek (Task 8) |
| `src/ui/index.css` | modified — the change marks move to the column's left edge (Task 8) |
| `test/shortcuts.test.ts`, `test/frame-keys.test.ts`, `test/ui/ShortcutMapDialog.test.tsx` | modified — the new scope (Task 1) |
| `test/ui/rehype-fold.test.tsx`, `test/ui/preview-folds.test.tsx`, `test/ui/PreviewPane.fold.test.tsx`, `test/ui/PreviewPane.fold-menu.test.tsx`, `test/ui/PreviewPane.unfold-menu.test.tsx`, `test/ui/markdown-folds.test.tsx`, `test/ui/monaco-markdown.test.tsx` | new — Tasks 2, 3, 4 and 5, 5, 5, 6, 7 |
| `test/ui/use-file-opener.test.tsx`, `test/ui/DocMarkdown.test.tsx`, `test/ui/gutter-marks.test.tsx`, `test/ui/monaco-fake.ts` | modified — Tasks 3, 4, 8, 7 and 8 |

## Index

| Task | Files | Lines | Risk |
|---|---|---|---|
| [Task 1: Shortcuts and their scope](#task-1-shortcuts-and-their-scope) | `src/types.ts`, `src/shortcut-registry.ts`, `src/shortcuts.ts`, `src/ui/components/settings/ShortcutsTab.tsx`, `src/ui/i18n.ts`, `test/shortcuts.test.ts`, `test/frame-keys.test.ts`, `test/ui/ShortcutMapDialog.test.tsx` | ~20 | Low |
| [Task 2: The rehype fold plugin](#task-2-the-rehype-fold-plugin) | `src/ui/lib/rehype-fold.ts`, `tsconfig.json`, `test/ui/rehype-fold.test.tsx` | ~75 | Low |
| [Task 3: The preview fold store](#task-3-the-preview-fold-store) | `src/ui/lib/preview-folds.ts`, `src/ui/components/CenterGroup.tsx`, `src/ui/hooks/use-file-opener.ts`, `tsconfig.json`, `test/ui/preview-folds.test.tsx`, `test/ui/use-file-opener.test.tsx` | ~70 | Low |
| [Task 4: Heading toggles in the preview](#task-4-heading-toggles-in-the-preview) | `src/ui/components/FoldHeading.tsx`, `src/ui/components/DocMarkdown.tsx`, `src/ui/components/MermaidDiagram.tsx`, `src/ui/hooks/use-preview-folds.ts`, `src/ui/components/PreviewPane.tsx`, `src/ui/i18n.ts`, `test/ui/DocMarkdown.test.tsx`, `test/ui/PreviewPane.fold.test.tsx` | ~100 | Medium |
| [Task 5: Fold all, keys, menu and anchors in the preview](#task-5-fold-all-keys-menu-and-anchors-in-the-preview) | `src/ui/hooks/use-preview-folds.ts`, `src/ui/components/PreviewPane.tsx`, `test/ui/PreviewPane.fold.test.tsx`, `test/ui/PreviewPane.fold-menu.test.tsx`, `test/ui/PreviewPane.unfold-menu.test.tsx` | ~150 | Medium |
| [Task 6: The markdown heading scanner](#task-6-the-markdown-heading-scanner) | `src/ui/lib/markdown-folds.ts`, `test/ui/markdown-folds.test.tsx` | ~100 | Low |
| [Task 7: Heading folding in the editor](#task-7-heading-folding-in-the-editor) | `src/ui/lib/monaco-markdown.ts`, `src/ui/monaco-internals.d.ts`, `src/ui/lib/monaco.ts`, `tsconfig.json`, `test/ui/monaco-fake.ts`, `test/ui/monaco-markdown.test.tsx` | ~75 | Medium |
| [Task 8: Fold clicks beside change marks](#task-8-fold-clicks-beside-change-marks) | `src/ui/lib/gutter-marks.ts`, `src/ui/index.css`, `test/ui/monaco-fake.ts`, `test/ui/gutter-marks.test.tsx` | ~20 | Medium |

## Tasks

### Task 1: Shortcuts and their scope

<details>
<summary>Task 1: Shortcuts and their scope</summary>

Until Tasks 5 and 7 land, Settings lists the two keys and they do nothing. That is temporary and needs no guard: nothing listens for them.

**Files:**
- Modify: `src/types.ts:1815`
- Modify: `src/shortcut-registry.ts:6-8`, `src/shortcut-registry.ts:111`
- Modify: `src/shortcuts.ts:118-122`
- Modify: `src/ui/components/settings/ShortcutsTab.tsx` (`SCOPE_KEY`)
- Modify: `src/ui/i18n.ts:2746`, `:2845`, `:7167`, `:7266`
- Test: `test/shortcuts.test.ts`, `test/frame-keys.test.ts`, `test/ui/ShortcutMapDialog.test.tsx`

**Interfaces:**
- Consumes: nothing.
- Produces: `OperationId` members `'foldAll'` and `'unfoldAll'`; `ShortcutScope` member `'markdown'`; message keys `shortcuts.foldAll`, `shortcuts.unfoldAll`, `shortcuts.scope.markdown`.

- [ ] **Step 1: Write the failing test**

In `test/shortcuts.test.ts`, in the test `the registry is the map: the nine scopes in order…`, change `nine` to `ten` in its name and add this line after the one asserting `rows('search')`:

```ts
  assert.deepEqual(rows('markdown'), ['foldAll', 'unfoldAll']);
```

Add this test at the end of the file:

```ts
test('foldAll and unfoldAll are Cmd/Ctrl+Alt+Shift+[ and ] on both tables, in the markdown scope, out of the terminal; they meet the views an editor sits in, never the flow', () => {
  assert.deepEqual([pair('foldAll'), pair('unfoldAll')], [['CmdOrCtrl+Alt+Shift+[', 'CmdOrCtrl+Alt+Shift+['], ['CmdOrCtrl+Alt+Shift+]', 'CmdOrCtrl+Alt+Shift+]']]);
  assert.equal(SHORTCUT_SCOPES[SHORTCUT_SCOPES.indexOf('search') + 1], 'markdown');
  for (const id of ['foldAll', 'unfoldAll'] as const) assert.deepEqual([shortcutDef(id).scope, shortcutDef(id).inTerminal], ['markdown', false], id);
  assert.deepEqual([collisions({}, MAC), collisions({}, OTHER)], [[], []]);
  assert.deepEqual(collisions({ foldAll: 'CmdOrCtrl+J' }, MAC), [['toggleConsole', 'foldAll']], 'a global key reaches the markdown views');
  assert.deepEqual(collisions({ foldAll: 'CmdOrCtrl+T' }, MAC), [['newTerminal', 'foldAll']], 'an activity\'s key acts beside the editor');
  assert.deepEqual(collisions({ foldAll: 'CmdOrCtrl+I' }, MAC), [['foldAll', 'askAgent']], 'the plugins view holds markdown editors too');
  assert.deepEqual(collisions({ foldAll: 'CmdOrCtrl+-' }, MAC), [], 'the flow\'s zoom: never both live');
});
```

In `test/frame-keys.test.ts`, add at the end:

```ts
test('a frame keeps the markdown scope\'s fold keys: they mean nothing outside a markdown view', () => {
  for (const isMac of PLATFORMS) {
    for (const binding of ['CmdOrCtrl+Alt+Shift+[', 'CmdOrCtrl+Alt+Shift+]']) assert.equal(forwards(binding, isMac), false, binding);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: `tsc` reports that `'foldAll'` is not assignable to `OperationId` and `'markdown'` is not a `ShortcutScope`.

- [ ] **Step 3: Write minimal implementation**

`src/types.ts`, after the line that ends in `'searchReplaceAll' // #868`:

```ts
  | 'foldAll' | 'unfoldAll' // a markdown preview's and editor's sections
```

`src/shortcut-registry.ts`: replace the comment and the scopes:

```ts
/** Where a key acts (#585), the atalhos section's cards in order: everywhere, with an activity shown, with the focus in the files tree (#818), with the focus in the busca pane (#868),
 * with the focus in a markdown editor or a preview's group, with the flow shown, with the plugins view shown (#313), with the benchmark view shown (#458), in a dialog, on the Settings page (#689). */
export const SHORTCUT_SCOPES = ['global', 'activities', 'files', 'search', 'markdown', 'flow', 'plugins', 'benchmark', 'dialogs', 'settings'] as const;
```

and add after the `searchReplaceAll` row:

```ts
  // Beside Monaco's own fold keys. Its fold-all chords start with ⌘K, which on macOS is `clear` here and never reaches it; off macOS a plain Ctrl+Alt is AltGr
  row('foldAll', both('CmdOrCtrl+Alt+Shift+['), 'markdown'),
  row('unfoldAll', both('CmdOrCtrl+Alt+Shift+]'), 'markdown'),
```

`src/shortcuts.ts`: replace the comment block, `isFilesAndActivities` and `scopesMeet`:

```ts
// Two keys meet when one can fire where the other acts (#585): the same scope, or either one global. The flow's keys act only with the flow
// shown and an activity's only with one shown, so Alt+1–9 can be both. The files tree sits inside the activities view, so its keys meet the
// activities' too (#818), never the flow's. A markdown editor sits in the activities and in the plugins view, so its keys meet both
const NESTED_SCOPES: readonly (readonly [ShortcutScope, ShortcutScope])[] = [['files', 'activities'], ['markdown', 'activities'], ['markdown', 'plugins']];
const isNested = (a: ShortcutScope, b: ShortcutScope): boolean => NESTED_SCOPES.some(([inner, outer]) => (a === inner && b === outer) || (a === outer && b === inner));
const scopesMeet = (a: ShortcutScope, b: ShortcutScope): boolean => a === b || a === 'global' || b === 'global' || isNested(a, b);
```

`src/ui/components/settings/ShortcutsTab.tsx`, inside `SCOPE_KEY`, after `search: 'shortcuts.scope.search',`:

```ts
markdown: 'shortcuts.scope.markdown',
```

`src/ui/i18n.ts`, English table, after `'shortcuts.searchReplaceAll': 'replace all',` and after `'shortcuts.scope.search': 'search pane',`:

```ts
  'shortcuts.foldAll': 'fold all sections',
  'shortcuts.unfoldAll': 'unfold all sections',
```

```ts
  'shortcuts.scope.markdown': 'markdown',
```

Portuguese table, after `'shortcuts.searchReplaceAll': 'substituir tudo',` and after `'shortcuts.scope.search': 'busca',`:

```ts
  'shortcuts.foldAll': 'recolher todas as seções',
  'shortcuts.unfoldAll': 'expandir todas as seções',
```

```ts
  'shortcuts.scope.markdown': 'markdown',
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS. `ShortcutsTab.test.tsx` and `shortcut-map.test.ts` follow `SHORTCUT_SCOPES` and stay green unchanged; `ShortcutMapDialog.test.tsx` lists the section titles, so `'markdown'` goes after `'busca'` there.

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/shortcut-registry.ts src/shortcuts.ts src/ui/components/settings/ShortcutsTab.tsx src/ui/i18n.ts test/shortcuts.test.ts test/frame-keys.test.ts test/ui/ShortcutMapDialog.test.tsx
git commit -m "feat: add the fold all and unfold all shortcuts in a markdown scope"
```

</details>

### Task 2: The rehype fold plugin

<details>
<summary>Task 2: The rehype fold plugin</summary>

**Files:**
- Create: `src/ui/lib/rehype-fold.ts`
- Modify: `tsconfig.json` (`exclude`)
- Test: `test/ui/rehype-fold.test.tsx`

**Interfaces:**
- Consumes: nothing.
- Produces: `interface FoldOptions { folded: ReadonlySet<string> }`; `interface FoldRoot { type: 'root'; children: HastChild[] }`; `type HastChild`; `rehypeFold(options: FoldOptions): (tree: FoldRoot) => FoldRoot`. A foldable heading carries the property `dataFold: 'open' | 'closed'`; a covered node carries `hidden: true`.

- [ ] **Step 1: Write the failing test**

`test/ui/rehype-fold.test.tsx`:

```tsx
import { expect, test } from 'vitest';
import { type FoldRoot, type HastChild, rehypeFold } from '@/lib/rehype-fold';

type Properties = Record<string, string | boolean | string[]>;
const el = (tagName: string, properties: Properties = {}, ...children: HastChild[]): HastChild => ({ type: 'element', tagName, properties, children });
const text = (value: string): HastChild => ({ type: 'text', value });
const heading = (level: number, id: string): HastChild => el(`h${level}`, { id }, text(id));
const p = (id: string): HastChild => el('p', { id }, text(id));
function fold(children: HastChild[], ...folded: string[]): HastChild[] {
  const root: FoldRoot = { type: 'root', children };
  return rehypeFold({ folded: new Set(folded) })(root).children;
}

// Every element with an id, at any depth: `id` or `id hidden`
function shown(children: HastChild[]): string[] {
  return children.flatMap((node) => (node.type !== 'element' ? [] : [
    ...(node.properties.id === undefined ? [] : [`${node.properties.id}${node.properties.hidden === true ? ' hidden' : ''}`]), ...shown(node.children),
  ]));
}
function stateOf(children: HastChild[], id: string): unknown {
  for (const node of children) {
    if (node.type !== 'element') continue;
    if (node.properties.id === id) return node.properties.dataFold;
    const inner = stateOf(node.children, id);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

const DOC = [heading(1, 'one'), p('a'), heading(2, 'one-a'), p('b'), heading(2, 'one-b'), p('c'), heading(1, 'two'), p('d')];

test('a closed # hides its ## and body up to the next #', () => {
  expect(shown(fold(DOC, 'one'))).toEqual(['one', 'a hidden', 'one-a hidden', 'b hidden', 'one-b hidden', 'c hidden', 'two', 'd']);
});

test('a closed ## stops at the next ## and at the next #', () => {
  expect(shown(fold(DOC, 'one-a'))).toEqual(['one', 'a', 'one-a', 'b hidden', 'one-b', 'c', 'two', 'd']);
  expect(shown(fold(DOC, 'one-b'))).toEqual(['one', 'a', 'one-a', 'b', 'one-b', 'c hidden', 'two', 'd']);
});

test('a skipped level folds with the heading above it, and a nested fold keeps its state under a closed one', () => {
  expect(shown(fold([heading(1, 'one'), heading(3, 'deep'), p('a'), heading(1, 'two')], 'one'))).toEqual(['one', 'deep hidden', 'a hidden', 'two']);
  expect(stateOf(fold(DOC, 'one', 'one-a'), 'one-a')).toBe('closed');
});

test('only a heading with something under it gets a fold state', () => {
  const tree = fold([heading(1, 'empty'), text('\n'), heading(1, 'full'), p('a'), heading(2, 'last'), text('\n')], 'full');
  expect(['empty', 'full', 'last'].map((id) => stateOf(tree, id))).toEqual([undefined, 'closed', undefined]);
});

test('the footnotes stay visible and their screen-reader heading gets no fold state', () => {
  const notes = el('section', { dataFootnotes: true, id: 'notes' }, el('h2', { id: 'label', className: ['sr-only'] }, text('Footnotes')), p('note'));
  const tree = fold([heading(1, 'one'), p('a'), notes], 'one', 'label');
  expect(shown(tree)).toEqual(['one', 'a hidden', 'notes', 'label', 'note']);
  expect(stateOf(tree, 'label')).toBeUndefined();
});

test('a heading in a quote folds only inside it', () => {
  const tree = fold([el('blockquote', { id: 'quote' }, heading(2, 'inner'), p('a')), p('after')], 'inner');
  expect(shown(tree)).toEqual(['quote', 'inner', 'a hidden', 'after']);
});

test('loose text hides in a span, blank text is left alone, and the input is not touched', () => {
  const input = [heading(1, 'one'), text('\n'), text('loose')];
  const before = structuredClone(input);
  const tree = fold(input, 'one');
  expect(tree.slice(1)).toEqual([text('\n'), el('span', { hidden: true }, text('loose'))]);
  expect(input).toEqual(before);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: `Cannot find module '@/lib/rehype-fold'`.

- [ ] **Step 3: Write minimal implementation**

`src/ui/lib/rehype-fold.ts`:

```ts
// The preview's folds: each heading with something under it carries its state (dataFold), and what a closed one covers is `hidden`. Last in
// the pipeline, after the sanitizer, so a document's own HTML cannot set dataFold. The blocks stay siblings: wrapping a section would give
// its blocks a new parent on every heading edit, and React would mount its diagrams again.
import type { ExtraProps } from 'react-markdown';

type HastElement = NonNullable<ExtraProps['node']>;
export type HastChild = HastElement['children'][number];
export interface FoldRoot { type: 'root'; children: HastChild[] }
/** folded: the ids of the closed headings, as the rendered document has them. */
export interface FoldOptions { folded: ReadonlySet<string> }

const HEADING = /^h([1-6])$/;

// A heading's level; undefined for any other node, and for the footnotes' screen-reader-only heading, which folds nothing
function levelOf(node: HastChild): number | undefined {
  if (node.type !== 'element') return undefined;
  const level = HEADING.exec(node.tagName)?.[1];
  const classes = node.properties.className;
  if (level === undefined || (Array.isArray(classes) && classes.includes('sr-only'))) return undefined;
  return Number(level);
}
const isFootnotes = (node: HastChild): boolean => node.type === 'element' && node.tagName === 'section' && 'dataFootnotes' in node.properties;
const isBlank = (node: HastChild): boolean => (node.type === 'text' ? node.value.trim() === '' : node.type !== 'element');

// Whether the heading at `index` has something under it before its section ends
function hasSection(children: readonly HastChild[], index: number, level: number): boolean {
  for (let i = index + 1; i < children.length; i += 1) {
    const next = children[i];
    if (isBlank(next)) continue;
    return !isFootnotes(next) && (levelOf(next) ?? Number.POSITIVE_INFINITY) > level;
  }
  return false;
}

function hide(node: HastChild): HastChild {
  if (node.type === 'element') return { ...node, properties: { ...node.properties, hidden: true } };
  return isBlank(node) ? node : { type: 'element', tagName: 'span', properties: { hidden: true }, children: [node] };
}

function foldChildren(children: readonly HastChild[], folded: ReadonlySet<string>): HastChild[] {
  let covering: number | undefined; // the level of the closed heading that hides the nodes being read
  return children.map((child, index) => {
    const level = levelOf(child);
    if (covering !== undefined && (isFootnotes(child) || (level !== undefined && level <= covering))) covering = undefined;
    const isHidden = covering !== undefined;
    let node: HastChild = child.type === 'element' ? { ...child, children: foldChildren(child.children, folded) } : child;
    if (node.type === 'element' && level !== undefined && typeof node.properties.id === 'string' && hasSection(children, index, level)) {
      const isClosed = folded.has(node.properties.id);
      node = { ...node, properties: { ...node.properties, dataFold: isClosed ? 'closed' : 'open' } };
      if (isClosed) covering ??= level;
    }
    return isHidden ? hide(node) : node;
  });
}

/** The rehype plugin: its transformer answers a new tree. */
export function rehypeFold({ folded }: FoldOptions): (tree: FoldRoot) => FoldRoot {
  return (tree) => ({ ...tree, children: foldChildren(tree.children, folded) });
}
```

In `tsconfig.json`, in `exclude`, after `"src/ui/lib/gutter-marks.ts", ` add:

```json
"src/ui/lib/rehype-fold.ts", 
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/lib/rehype-fold.ts tsconfig.json test/ui/rehype-fold.test.tsx
git commit -m "feat: add a rehype plugin that folds sections by heading"
```

</details>

### Task 3: The preview fold store

<details>
<summary>Task 3: The preview fold store</summary>

**Files:**
- Create: `src/ui/lib/preview-folds.ts`
- Modify: `src/ui/components/CenterGroup.tsx:145-151`
- Modify: `src/ui/hooks/use-file-opener.ts:38-42`
- Modify: `tsconfig.json` (`exclude`)
- Test: `test/ui/preview-folds.test.tsx`, `test/ui/use-file-opener.test.tsx`

**Interfaces:**
- Consumes: nothing from earlier tasks. Existing: `models.onRenamed(listener: (activityId, from, to) => void): () => void`, `renamedPath(path, from, to): string | undefined`.
- Produces, from `@/lib/preview-folds`: `subscribe(listener: () => void): () => void`; `foldsOf(activityId: string, path: string): ReadonlySet<string>`; `toggle(activityId, path, id: string): void`; `foldAll(activityId, path, ids: readonly string[]): void`; `unfold(activityId, path, ids: readonly string[]): void`; `unfoldAll(activityId, path): void`; `forget(activityId, path): void`; `forgetExcept(live: ReadonlySet<string>): void`.

- [ ] **Step 1: Write the failing test**

`test/ui/preview-folds.test.tsx`:

```tsx
import { afterEach, expect, test, vi } from 'vitest';
import { dropBuffer } from '@/components/CenterGroup';
import * as models from '@/lib/editor-models';
import * as folds from '@/lib/preview-folds';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);
vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));

const A = 'local:site'; // a local activity's id holds a colon, as the key does
const idsOf = (path: string, activityId = A): string[] => [...folds.foldsOf(activityId, path)];

afterEach(() => { folds.forgetExcept(new Set()); });

test('an unknown file answers one shared empty set, and each write a new set, the old one untouched', () => {
  expect(folds.foldsOf(A, 'a.md')).toBe(folds.foldsOf(A, 'b.md'));
  folds.toggle(A, 'a.md', 'x');
  const first = folds.foldsOf(A, 'a.md');
  folds.toggle(A, 'a.md', 'y');
  expect([[...first], idsOf('a.md'), idsOf('b.md')]).toEqual([['x'], ['x', 'y'], []]);
  folds.toggle(A, 'a.md', 'x');
  expect(idsOf('a.md')).toEqual(['y']);
});

test('fold all, unfold some and unfold all; a subscriber hears each until it leaves', () => {
  const heard = vi.fn();
  const leave = folds.subscribe(heard);
  folds.foldAll(A, 'a.md', ['x', 'y', 'z']);
  folds.unfold(A, 'a.md', ['x', 'z']);
  expect(idsOf('a.md')).toEqual(['y']);
  folds.unfoldAll(A, 'a.md');
  expect(idsOf('a.md')).toEqual([]);
  expect(heard).toHaveBeenCalledTimes(3);
  leave();
  folds.toggle(A, 'a.md', 'x');
  expect(heard).toHaveBeenCalledTimes(3);
});

test('a renamed folder moves the folds of the files under it, in its own activity only', () => {
  folds.toggle(A, 'docs/a.md', 'x');
  folds.toggle('other', 'docs/a.md', 'y');
  models.renamed(A, 'docs', 'notes');
  expect([idsOf('docs/a.md'), idsOf('notes/a.md'), idsOf('docs/a.md', 'other')]).toEqual([[], ['x'], ['y']]);
});

test('closing a preview tab forgets its folds; closing the same file\'s editor tab does not', () => {
  folds.toggle(A, 'a.md', 'x');
  dropBuffer({ kind: 'file', path: 'a.md' }, A, false);
  expect(idsOf('a.md')).toEqual(['x']);
  dropBuffer({ kind: 'preview', path: 'a.md' }, A, false);
  expect(idsOf('a.md')).toEqual([]);
});
```

In `test/ui/use-file-opener.test.tsx`, add the import `import * as folds from '@/lib/preview-folds';` and at the end:

```tsx
test('a deleted activity\'s preview folds go, a listed one\'s stay', () => {
  folds.toggle(tasked.activity.id, 'a.md', 'x');
  folds.toggle('a-gone', 'a.md', 'x');
  renderHook(() => useFileOpener([tasked], vi.fn()));
  expect([folds.foldsOf(tasked.activity.id, 'a.md').size, folds.foldsOf('a-gone', 'a.md').size]).toEqual([1, 0]);
  folds.forgetExcept(new Set());
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: `Cannot find module '@/lib/preview-folds'`.

- [ ] **Step 3: Write minimal implementation**

`src/ui/lib/preview-folds.ts`:

```ts
// The previews' folded headings, at module level: a pane unmounts when another activity shows, and its folds last while its tab is open.
// Dropped by the tab's close (dropBuffer) and with a deleted activity.
import * as models from '@/lib/editor-models';
import { renamedPath } from '@/lib/file-tree';

interface FileFolds { activityId: string; path: string; ids: ReadonlySet<string> }

const NONE: ReadonlySet<string> = new Set(); // one value: useSyncExternalStore compares it by identity
let files: ReadonlyMap<string, FileFolds> = new Map();
const listeners = new Set<() => void>();
const keyOf = (activityId: string, path: string): string => `${activityId}:${path}`;

function replaceAll(entries: readonly FileFolds[]): void {
  files = new Map(entries.map((entry) => [keyOf(entry.activityId, entry.path), entry]));
  for (const listener of listeners) listener();
}
function setIds(activityId: string, path: string, ids: ReadonlySet<string>): void {
  const others = [...files.values()].filter((entry) => entry.activityId !== activityId || entry.path !== path);
  replaceAll(ids.size === 0 ? others : [...others, { activityId, path, ids }]);
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The ids of a file's folded headings, as its rendered document has them. */
export const foldsOf = (activityId: string, path: string): ReadonlySet<string> => files.get(keyOf(activityId, path))?.ids ?? NONE;

export const foldAll = (activityId: string, path: string, ids: readonly string[]): void => setIds(activityId, path, new Set(ids));
export const unfoldAll = (activityId: string, path: string): void => setIds(activityId, path, NONE);
export const unfold = (activityId: string, path: string, ids: readonly string[]): void =>
  setIds(activityId, path, new Set([...foldsOf(activityId, path)].filter((id) => !ids.includes(id))));
export function toggle(activityId: string, path: string, id: string): void {
  const ids = foldsOf(activityId, path);
  if (ids.has(id)) unfold(activityId, path, [id]);
  else foldAll(activityId, path, [...ids, id]);
}

/** A closed tab's folds go: the file opens unfolded the next time. */
export const forget = unfoldAll;
/** Only the listed activities keep their folds: a deleted one has no tab left to close. */
export const forgetExcept = (live: ReadonlySet<string>): void => replaceAll([...files.values()].filter((entry) => live.has(entry.activityId)));

// A renamed file or folder keeps its folds, as its tab follows it (#818). Never unsubscribed: the store lives as long as the page
models.onRenamed((activityId, from, to) => replaceAll([...files.values()].map((entry) => {
  const path = entry.activityId === activityId ? renamedPath(entry.path, from, to) : undefined;
  return path === undefined ? entry : { ...entry, path };
})));
```

`src/ui/components/CenterGroup.tsx`: add `import * as previewFolds from '@/lib/preview-folds';` after the `fileBase` import, and replace `dropBuffer` with:

```ts
/** A file tab's buffer and its base go with the last tab that shows them (#717, #668): a close, or a dock to the main window (#553). A
 * preview has no buffer; its folds go with its tab. */
export function dropBuffer(item: CenterTabRef, activityId: string, isShared: boolean): void {
  if (item.kind === 'preview') previewFolds.forget(activityId, item.path);
  const buffer = bufferPath(item);
  if (buffer === undefined || isShared) return;
  models.close(activityId, buffer);
  fileBase.close(activityId, buffer);
}
```

`src/ui/hooks/use-file-opener.ts`: add `import * as previewFolds from '@/lib/preview-folds';` after the `fileBase` import, and add inside the first effect, after `fileBase.closeExcept(…)`:

```ts
    previewFolds.forgetExcept(new Set(ids.split('\n'))); // nor its previews' folds
```

In `tsconfig.json`, in `exclude`, after `"src/ui/lib/rehype-fold.ts", ` add:

```json
"src/ui/lib/preview-folds.ts", 
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/lib/preview-folds.ts src/ui/components/CenterGroup.tsx src/ui/hooks/use-file-opener.ts tsconfig.json test/ui/preview-folds.test.tsx test/ui/use-file-opener.test.tsx
git commit -m "feat: keep a preview's folded headings while its tab is open"
```

</details>

### Task 4: Heading toggles in the preview

<details>
<summary>Task 4: Heading toggles in the preview</summary>

**Files:**
- Create: `src/ui/components/FoldHeading.tsx`, `src/ui/hooks/use-preview-folds.ts`
- Modify: `src/ui/components/DocMarkdown.tsx:67-121`, `src/ui/components/MermaidDiagram.tsx:39-75`, `src/ui/components/PreviewPane.tsx:113-131`, `src/ui/i18n.ts:1019`, `:5451`
- Test: `test/ui/DocMarkdown.test.tsx`, `test/ui/PreviewPane.fold.test.tsx`

**Interfaces:**
- Consumes: `rehypeFold({ folded })` (Task 2), which sets `dataFold: 'open' | 'closed'` and `hidden: true`; `folds.subscribe`, `folds.foldsOf(activityId, path)`, `folds.toggle(activityId, path, id)` (Task 3).
- Produces: `FoldHeading` whose rendered heading has the attribute `data-fold` and whose wrapper has `data-fold-row`; `DocMarkdownProps { text; repository?; folded: ReadonlySet<string>; onLink(href): void; onToggleFold(id: string): void }`; `usePreviewFolds(activityId: string, path: string): { folded: ReadonlySet<string>; toggle(id: string): void }`, which Task 5 extends.

- [ ] **Step 1: Write the failing test**

In `test/ui/DocMarkdown.test.tsx`, add the type import and the wrapper below, which gives the existing tests the two new props, then replace every `<DocMarkdown ` in the tests with `<Doc ` (the wrapper's own line excepted):

```tsx
import type { ComponentProps } from 'react';
```

```tsx
const NO_FOLDS: ReadonlySet<string> = new Set();
type DocProps = Partial<ComponentProps<typeof DocMarkdown>> & { text: string };
const Doc = (props: DocProps) => <DocMarkdown folded={NO_FOLDS} onLink={vi.fn()} onToggleFold={vi.fn()} {...props} />;
```

Add at the end of the file:

```tsx
const folded = (...ids: string[]): ReadonlySet<string> => new Set(ids.map((id) => `user-content-${id}`));

test('a heading with a section has a toggle named by it, beside it, so the heading\'s own name is unchanged; a click asks for its id', async () => {
  const onToggleFold = vi.fn();
  const { rerender } = render(<Doc text={'# One\n\nbody\n\n# Empty'} onToggleFold={onToggleFold} />);
  const toggle = screen.getByRole('button', { name: 'One' });
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(toggle).toHaveAttribute('title', 'recolher seção');
  expect(screen.getByRole('heading', { level: 1, name: 'One' })).toHaveAttribute('id', 'user-content-one');
  expect(screen.queryByRole('button', { name: 'Empty' })).toBeNull();
  await userEvent.click(toggle);
  expect(onToggleFold.mock.calls).toEqual([['user-content-one']]);
  rerender(<Doc text={'# One\n\nbody\n\n# Empty'} folded={folded('one')} />);
  expect(screen.getByRole('button', { name: 'One' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: 'One' })).toHaveAttribute('title', 'expandir seção');
  expect(screen.getByText('body')).toHaveAttribute('hidden');
});

test('an alert, a code block and a nested heading with its toggle hide in a closed section', () => {
  const { container } = render(<Doc text={'# One\n\n> [!NOTE]\n> careful\n\n```js\ncode\n```\n\n## Inner\n\nbody'} folded={folded('one')} />);
  expect(container.querySelector('aside')).toHaveAttribute('hidden');
  expect(container.querySelector('pre')).toHaveAttribute('hidden');
  expect(screen.queryByRole('heading', { name: 'Inner' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Inner' })).toBeNull();
});

test('a diagram hides in a closed section and is the same element once it opens again', async () => {
  const text = '# One\n\n```mermaid\ngraph TD; Fold-->Unfold\n```';
  const { container, rerender } = render(<Doc text={text} />);
  const diagram = await screen.findByTestId('diagram');
  rerender(<Doc text={text} folded={folded('one')} />);
  expect(container.querySelector('[data-mermaid]')).toHaveAttribute('hidden');
  rerender(<Doc text={text} />);
  expect(container.querySelector('[data-mermaid]')).not.toHaveAttribute('hidden');
  expect(screen.getByTestId('diagram')).toBe(diagram);
});
```

`test/ui/PreviewPane.fold.test.tsx`:

```tsx
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PreviewPane } from '@/components/PreviewPane';
import { FileOpenerContext, type OpenFile } from '@/components/terminal-tabs';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import * as models from '@/lib/editor-models';
import * as folds from '@/lib/preview-folds';
import type { Task } from '../../src/types';
import { jsonResponse } from '../fakes';
import { taskPairOf } from '../fixtures/work';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const A = 'a-I1';
const PATH = 'docs/a.md';
const DOC = '# One\n\nfirst\n\n## Inner\n\nsecond\n\n# Two\n\nthird\n';
const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const activity: Activity = { kind: 'task', ...taskPairOf('I1', { worktree: '/w/hive-1' }), task, runs: [], sessions: [], status: 'working', worker: true };
const openFile = vi.fn<OpenFile>(() => true);
let texts: Record<string, string> = {};
const pane = (path = PATH, active = true) => (
  <FileOpenerContext.Provider value={openFile}><PreviewPane activity={activity} path={path} label={path} active={active} /></FileOpenerContext.Provider>
);
const toggle = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name });

beforeEach(() => {
  setLanguage('pt');
  texts = { [PATH]: DOC };
  openFile.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/file-version')) return jsonResponse({ version: 'v1' });
    const text = Object.entries(texts).find(([path]) => decodeURIComponent(url).includes(path))?.[1] ?? DOC;
    return jsonResponse({ path: PATH, text, version: 'v1' });
  }));
});
afterEach(() => {
  folds.forgetExcept(new Set());
  models.closeExcept(new Set());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('a heading\'s toggle collapses its section to the title, and a second click expands it', async () => {
  const user = userEvent.setup();
  render(pane());
  await user.click(await toggle('One'));
  expect(screen.getByText('first')).not.toBeVisible();
  expect(screen.getByText('second')).not.toBeVisible();
  expect(screen.getByText('third')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'One' })).toBeVisible();
  await user.click(await toggle('One'));
  expect(screen.getByText('first')).toBeVisible();
  expect(screen.getByText('second')).toBeVisible();
});

test('a nested fold comes back as it was', async () => {
  const user = userEvent.setup();
  render(pane());
  await user.click(await toggle('Inner'));
  await user.click(await toggle('One'));
  await user.click(await toggle('One'));
  expect(screen.getByText('first')).toBeVisible();
  expect(screen.getByText('second')).not.toBeVisible();
});

test('the folds survive an unmount, are kept per file and follow a rename', async () => {
  const user = userEvent.setup();
  const first = render(pane());
  await user.click(await toggle('One'));
  first.unmount();
  const other = render(pane('docs/b.md'));
  expect(await toggle('One')).toHaveAttribute('aria-expanded', 'true');
  other.unmount();
  const again = render(pane());
  expect(await toggle('One')).toHaveAttribute('aria-expanded', 'false');
  again.unmount();
  act(() => models.renamed(A, 'docs', 'notes'));
  render(pane('notes/a.md'));
  expect(await toggle('One')).toHaveAttribute('aria-expanded', 'false');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: `tsc -p src/ui` says `folded` does not exist on `DocMarkdownProps`; the vitest files find no button named `One`.

- [ ] **Step 3: Write minimal implementation**

`src/ui/i18n.ts`, after the `'preview.title'` line of the English table, then of the Portuguese one:

```ts
  'preview.fold': 'fold section', 'preview.unfold': 'unfold section',
```

```ts
  'preview.fold': 'recolher seção', 'preview.unfold': 'expandir seção',
```

`src/ui/components/FoldHeading.tsx`:

```tsx
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';
import { t } from '@/i18n';

export type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
export type FoldHeadingProps = ComponentProps<'h1'> & ExtraProps & { tag: HeadingTag; onToggleFold(id: string): void }; // not onToggle: React's own

const TOGGLE = 'absolute -left-5.5 flex size-5 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring';
// The 20px button centred on the first line of its heading: h1 and h2 have 28px lines, the others 23 to 24px
const TOP: Record<HeadingTag, string> = { h1: 'top-1', h2: 'top-1', h3: 'top-0.5', h4: 'top-0.5', h5: 'top-0.5', h6: 'top-0.5' };

/** A preview's heading. One rehype-fold gave a state has its toggle in the pane's left padding, so no text moves; the toggle is the heading's
 * sibling, which keeps the heading's own accessible name. */
export function FoldHeading({ tag: Tag, onToggleFold, node, id, hidden, children, ...props }: FoldHeadingProps) {
  const state = node?.properties.dataFold;
  if (id === undefined || (state !== 'open' && state !== 'closed')) return <Tag {...props} id={id} hidden={hidden}>{children}</Tag>;
  const isOpen = state === 'open';
  const Icon = isOpen ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div data-fold-row="" hidden={hidden} className="relative">
      <button type="button" aria-expanded={isOpen} aria-labelledby={id} title={t(isOpen ? 'preview.fold' : 'preview.unfold')} className={`${TOGGLE} ${TOP[Tag]}`} onClick={() => onToggleFold(id)}>
        <Icon aria-hidden="true" className="size-4" />
      </button>
      <Tag {...props} id={id}>{children}</Tag>
    </div>
  );
}
```

`src/ui/components/MermaidDiagram.tsx`: replace the signature, then the first lines of the two returns:

```tsx
export function MermaidDiagram({ code, hidden }: { code: string; hidden?: boolean }) {
```

```tsx
  if (drawn.status === 'ready') return <div ref={host} hidden={hidden} data-mermaid="" className="flex justify-center overflow-auto py-2" />;
  return (
    <div hidden={hidden} className="flex flex-col gap-1">
```

`src/ui/components/DocMarkdown.tsx`: replace the `react` import with the first line below and add the other two:

```tsx
import { type ComponentProps, type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { FoldHeading, type HeadingTag } from '@/components/FoldHeading';
import { rehypeFold } from '@/lib/rehype-fold';
```

Replace `AlertAside`'s first lines:

```tsx
function AlertAside({ kind, hidden, children }: { kind: AlertKind; hidden?: boolean; children: ReactNode }) {
  const { Icon, title } = ALERT[kind];
  return (
    <aside data-alert={kind} hidden={hidden} className="flex flex-col gap-1 rounded-md border px-3 py-2">
```

Replace everything from the comment above `componentsFor` to the end of the file:

```tsx
// Links (#697): http(s) and mailto open outside, as IssueMarkdown's do; any other (an anchor, a file) goes to the preview's onLink. An aside
// remark-alerts marked draws as its alert, a mermaid block as its diagram, a heading with its fold toggle. The ones that draw their own
// element pass `hidden` on: rehype-fold hides a closed section with it
function componentsFor(onLink: (href: string) => void, onToggleFold: (id: string) => void): Components {
  const heading = (tag: HeadingTag) => (props: ComponentProps<'h1'> & ExtraProps) => <FoldHeading {...props} tag={tag} onToggleFold={onToggleFold} />;
  return {
    h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'), h5: heading('h5'), h6: heading('h6'),
    a: ({ node: _node, href, children, ...props }) => (href !== undefined && isExternalHref(href)
      ? <a {...props} href={href} target="_blank" rel="noreferrer">{children}</a>
      // auxclick: a middle click would otherwise open the file's or the anchor's URL in a new window of the Electron shell
      : <a {...props} href={href} onAuxClick={(event) => event.preventDefault()} onClick={(event) => { event.preventDefault(); if (href !== undefined) onLink(href); }}>{children}</a>),
    aside: ({ node, children, ...props }) => {
      const kind = node?.properties.dataAlert;
      return isAlertKind(kind) ? <AlertAside kind={kind} hidden={props.hidden}>{children}</AlertAside> : <aside {...props}>{children}</aside>;
    },
    pre: ({ node, children, ...props }) => {
      const code = mermaidCode(node);
      return code === undefined ? <pre {...props}>{children}</pre> : <MermaidDiagram code={code} hidden={props.hidden} />;
    },
  };
}

/** repository: the task's `owner/name` (item.facets.repository), for its #N and @user links; undefined, they stay text. folded: the ids of
 * the headings whose section is hidden; onToggleFold: a click on a heading's toggle. */
export interface DocMarkdownProps { text: string; repository?: string; folded: ReadonlySet<string>; onLink(href: string): void; onToggleFold(id: string): void }

/** A markdown document from the disk, rendered as GitHub renders it (#697): the preview pane's body. IssueMarkdown stays as it is: an issue
 * body keeps raw HTML off. */
export function DocMarkdown({ text, repository, folded, onLink, onToggleFold }: DocMarkdownProps) {
  // Built once (#906): a new components object each render gives react-markdown new component types, and React mounts every diagram
  // again, its code back in its place until mermaid draws it; the links and the toggles read the latest callbacks instead
  const latest = useRef({ onLink, onToggleFold });
  useLayoutEffect(() => { latest.current = { onLink, onToggleFold }; });
  const components = useMemo(() => componentsFor((href) => latest.current.onLink(href), (id) => latest.current.onToggleFold(id)), []);
  return (
    <div className={PROSE}>
      <Markdown remarkPlugins={remarkFor(repository)} rehypePlugins={[...REHYPE, [rehypeFold, { folded }]]} components={components}>{text}</Markdown>
    </div>
  );
}
```

`src/ui/hooks/use-preview-folds.ts`:

```ts
// One preview pane's folds: its file's entry of the store (preview-folds.ts).
import { useSyncExternalStore } from 'react';
import * as folds from '@/lib/preview-folds';

export interface PreviewFolds { folded: ReadonlySet<string>; toggle(id: string): void }

export function usePreviewFolds(activityId: string, path: string): PreviewFolds {
  const folded = useSyncExternalStore(folds.subscribe, () => folds.foldsOf(activityId, path));
  return { folded, toggle: (id) => folds.toggle(activityId, path, id) };
}
```

`src/ui/components/PreviewPane.tsx`: add `import { usePreviewFolds } from '@/hooks/use-preview-folds';` after the `use-file-version` import, add inside `PreviewPane` after `const read = …`:

```tsx
  const { folded, toggle } = usePreviewFolds(activityId, path);
```

and replace the `DocMarkdown` line:

```tsx
          <DocMarkdown text={read.text} repository={repositoryOf(activity)} folded={folded} onLink={onLink} onToggleFold={toggle} />
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/components/FoldHeading.tsx src/ui/components/DocMarkdown.tsx src/ui/components/MermaidDiagram.tsx src/ui/hooks/use-preview-folds.ts src/ui/components/PreviewPane.tsx src/ui/i18n.ts test/ui/DocMarkdown.test.tsx test/ui/PreviewPane.fold.test.tsx
git commit -m "feat: fold a section from its heading in the markdown preview"
```

</details>

### Task 5: Fold all, keys, menu and anchors in the preview

<details>
<summary>Task 5: Fold all, keys, menu and anchors in the preview</summary>

**Files:**
- Modify: `src/ui/hooks/use-preview-folds.ts` (whole file), `src/ui/components/PreviewPane.tsx:1-38`, `:75-133`
- Test: `test/ui/PreviewPane.fold.test.tsx`, `test/ui/PreviewPane.fold-menu.test.tsx`, `test/ui/PreviewPane.unfold-menu.test.tsx`

**Interfaces:**
- Consumes: ids `'foldAll'`, `'unfoldAll'` and their `shortcuts.*` labels (Task 1); the store (Task 3); `[data-fold]` on a foldable heading and `[data-fold-row]` on its wrapper (Task 4). Existing: `onShortcutKey(shortcuts, act, accepts)` in `@/lib/dock-layout`, `KeyHint` in `@/components/KeyHint`.
- Produces: `usePreviewFolds(activityId: string, path: string, scroller: RefObject<HTMLElement | null>): PreviewFolds` with `folded`, `toggle(id)`, `foldAll()`, `unfoldAll()`, `canFold(): boolean`, `reveal(anchor: string): void`; `useFoldKeys(pane: RefObject<HTMLElement | null>, active: boolean, folds: PreviewFolds): void`.

- [ ] **Step 1: Write the failing test**

In `test/ui/PreviewPane.fold.test.tsx`, add `fireEvent` and `waitFor` to the `@testing-library/react` import, and at the end:

```tsx
const press = (target: Element, code: 'BracketLeft' | 'BracketRight'): void => {
  fireEvent.keyDown(target, { key: code === 'BracketLeft' ? '{' : '}', code, ctrlKey: true, altKey: true, shiftKey: true });
};
const expanded = (): (string | null)[] => screen.getAllByRole('button', { hidden: true }).map((button) => button.getAttribute('aria-expanded'));
function trackScrolls(): string[] {
  const scrolled: string[] = [];
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this.id); });
  return scrolled;
}

test('the keys fold and unfold every section, nested ones included, with the focus anywhere in the preview\'s group', async () => {
  render(<div data-center-group="g1"><button type="button">tab</button>{pane()}</div>);
  await toggle('One');
  press(screen.getByText('tab'), 'BracketLeft');
  expect(screen.getByText('third')).not.toBeVisible();
  expect(expanded().slice(1)).toEqual(['false', 'false', 'false']);
  press(screen.getByText('tab'), 'BracketRight');
  expect(expanded().slice(1)).toEqual(['true', 'true', 'true']);
});

test('the keys do nothing in an inactive pane or with the focus in another group', async () => {
  const both = (active: boolean) => (
    <><div data-center-group="g1"><button type="button">mine</button>{pane(PATH, active)}</div><div data-center-group="g2"><button type="button">other</button></div></>
  );
  const { rerender } = render(both(true));
  await screen.findByText('first');
  press(screen.getByText('other'), 'BracketLeft');
  expect(screen.getByText('first')).not.toHaveAttribute('hidden');
  rerender(both(false));
  press(screen.getByText('mine'), 'BracketLeft');
  expect(screen.getByText('first')).not.toHaveAttribute('hidden'); // not toBeVisible: an inactive pane has no opacity
});

test('fold all moves the focus out of what it hides, so the next key still works', async () => {
  render(pane());
  const inner = await toggle('Inner');
  inner.focus();
  press(inner, 'BracketLeft');
  const scroller = document.activeElement;
  expect(scroller).toHaveAttribute('tabindex', '0');
  if (scroller !== null) press(scroller, 'BracketRight');
  expect(screen.getByText('second')).toBeVisible();
});

test('a link to an anchor in a folded section unfolds what covers it, then scrolls', async () => {
  const user = userEvent.setup();
  const scrolled = trackScrolls();
  texts = { [PATH]: '[go](#inner) [deep](#x)\n\n# One\n\n## Before\n\nbefore\n\n## Inner\n\nsecond <a id="x"></a>\n' };
  render(pane());
  await toggle('One');
  act(() => folds.foldAll(A, PATH, ['one', 'before', 'inner'].map((id) => `user-content-${id}`)));
  await user.click(screen.getByRole('link', { name: 'go' }));
  expect(scrolled).toEqual(['user-content-inner']);
  expect(screen.getByRole('heading', { name: 'Inner' })).toBeVisible();
  expect(screen.getByText('before')).not.toBeVisible(); // a previous sibling of the target heading covers nothing of it
  expect(await toggle('Inner')).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByRole('link', { name: 'deep' }));
  expect(scrolled).toEqual(['user-content-inner', 'user-content-x']);
  expect(await toggle('Inner')).toHaveAttribute('aria-expanded', 'true');
  expect(await toggle('Before')).toHaveAttribute('aria-expanded', 'false');
});

test('a link into the footnotes unfolds nothing', async () => {
  const user = userEvent.setup();
  const scrolled = trackScrolls();
  texts = { [PATH]: 'text[^1]\n\n# One\n\nfirst\n\n[^1]: note\n' };
  render(pane());
  await user.click(await toggle('One'));
  await user.click(screen.getByRole('link', { name: '1' }));
  expect(scrolled).toHaveLength(1);
  expect(screen.getByText('first')).not.toBeVisible();
});

test('a link in another preview unfolds the target\'s section there too', async () => {
  const user = userEvent.setup();
  const scrolled = trackScrolls();
  texts = { [PATH]: '[spec](b.md#inner)\n', 'docs/b.md': DOC };
  folds.foldAll(A, 'docs/b.md', ['user-content-one']);
  const first = render(pane());
  await user.click(await screen.findByRole('link', { name: 'spec' }));
  first.unmount();
  render(pane('docs/b.md'));
  await waitFor(() => expect(scrolled).toEqual(['user-content-inner']));
  expect(screen.getByText('second')).toBeVisible();
});
```

`test/ui/PreviewPane.fold-menu.test.tsx` (one menu pick per file: Radix's ContextMenu opens once per file under jsdom, see `Flow.contextmenu.test.tsx`):

```tsx
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { PreviewPane } from '@/components/PreviewPane';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import type { Task } from '../../src/types';
import { jsonResponse } from '../fakes';
import { taskPairOf } from '../fixtures/work';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const activity: Activity = { kind: 'task', ...taskPairOf('I1', { worktree: '/w/hive-1' }), task, runs: [], sessions: [], status: 'working', worker: true };

test('the preview\'s context menu folds every section, its shortcut beside it, and leaves the focus where the fold keys work', async () => {
  setLanguage('en');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => jsonResponse(url.includes('/file-version') ? { version: 'v1' } : { path: 'a.md', text: '# One\n\nfirst [link](#one)\n', version: 'v1' })));
  render(<PreviewPane activity={activity} path="a.md" label="preview" active />);
  const link = await screen.findByRole('link', { name: 'link' });
  link.focus();
  fireEvent.contextMenu(link);
  const item = screen.getByRole('menuitem', { name: /^fold all sections/ });
  expect(item).toHaveTextContent('Ctrl+Alt+Shift+[');
  fireEvent.click(item);
  expect(link).not.toBeVisible();
  await waitFor(() => expect(document.activeElement).toHaveAttribute('tabindex', '0'));
  vi.unstubAllGlobals();
});
```

`test/ui/PreviewPane.unfold-menu.test.tsx`:

```tsx
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { PreviewPane } from '@/components/PreviewPane';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import * as folds from '@/lib/preview-folds';
import type { Task } from '../../src/types';
import { jsonResponse } from '../fakes';
import { taskPairOf } from '../fixtures/work';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const activity: Activity = { kind: 'task', ...taskPairOf('I1', { worktree: '/w/hive-1' }), task, runs: [], sessions: [], status: 'working', worker: true };

test('the preview\'s context menu unfolds every section', async () => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => jsonResponse(url.includes('/file-version') ? { version: 'v1' } : { path: 'a.md', text: '# One\n\nfirst\n', version: 'v1' })));
  folds.foldAll(activity.activity.id, 'a.md', ['user-content-one']);
  render(<PreviewPane activity={activity} path="a.md" label="preview" active />);
  fireEvent.contextMenu(await screen.findByRole('heading', { name: 'One' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /^expandir todas as seções/ }));
  expect(screen.getByText('first')).toBeVisible();
  vi.unstubAllGlobals();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: the key tests find `third` still visible, the anchor tests find the target hidden, and no `menuitem` exists.

- [ ] **Step 3: Write minimal implementation**

Replace `src/ui/hooks/use-preview-folds.ts`:

```ts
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
```

`src/ui/components/PreviewPane.tsx`:

Delete `anchorIn` with its comment, and `scrollTo` (they moved to the hook). Replace the imports of `react` and of the hook, and add the menu's:

```tsx
import { type ReactNode, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { KeyHint } from '@/components/KeyHint';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { type PreviewFolds, useFoldKeys, usePreviewFolds } from '@/hooks/use-preview-folds';
```

Replace `useLinks` and `usePendingAnchor`, and add the two components after them:

```tsx
// A link's click (#697): an anchor scrolls this pane; a file opens through the dock's opener, a markdown one as its preview with its anchor
// kept for that pane; anything else does nothing
function useLinks(activity: Activity, path: string, reveal: PreviewFolds['reveal']): (href: string) => void {
  const openFile = useOpenFile();
  return (href) => {
    const link = docLink(href, path);
    if (link.kind === 'anchor') return reveal(link.id);
    if (link.kind !== 'file') return;
    const ref = fileRefPath(link.path, activity.activity.worktree);
    if (ref === path && link.anchor !== undefined) return reveal(link.anchor);
    if (ref !== undefined && link.isMarkdown && link.anchor !== undefined) askAnchor(anchorKey(activity.activity.id, ref), link.anchor);
    const isOpen = openFile?.(activityKey(activity), link.path, undefined, link.isMarkdown ? PREVIEW : undefined) ?? false;
    if (!isOpen && ref !== undefined) pendingAnchors.delete(anchorKey(activity.activity.id, ref));
  };
}

// The anchor another preview's link asked for, scrolled to once this pane shows its document, at once when it already does (#697). A document
// that cannot be read drops it
function usePendingAnchor(activityId: string, path: string, isReady: boolean, hasFailed: boolean, reveal: PreviewFolds['reveal']): void {
  useEffect(() => {
    const key = anchorKey(activityId, path);
    if (hasFailed) pendingAnchors.delete(key);
    if (!isReady) return undefined;
    const take = (): void => {
      const anchor = pendingAnchors.get(key);
      if (anchor === undefined) return;
      pendingAnchors.delete(key);
      reveal(anchor);
    };
    take();
    waiters.set(key, take);
    return () => { if (waiters.get(key) === take) waiters.delete(key); };
  }, [activityId, path, isReady, hasFailed, reveal]);
}

// The menu's items, mounted as it opens, so canFold reads the document as it is then
function FoldItems({ folds, onPick }: { folds: PreviewFolds; onPick(): void }) {
  const isOff = !folds.canFold();
  const pick = (act: () => void) => (): void => { onPick(); act(); };
  return (
    <>
      <ContextMenuItem disabled={isOff} onSelect={pick(folds.foldAll)}>{t('shortcuts.foldAll')}<KeyHint id="foldAll" /></ContextMenuItem>
      <ContextMenuItem disabled={isOff} onSelect={pick(folds.unfoldAll)}>{t('shortcuts.unfoldAll')}<KeyHint id="unfoldAll" /></ContextMenuItem>
    </>
  );
}

// The document's scroller under its fold menu. Focusable: a click in the document gives it the focus, which the fold keys need
function PreviewScroller({ scroller, folds, children }: { scroller: RefObject<HTMLDivElement | null>; folds: PreviewFolds; children: ReactNode }) {
  const hasPicked = useRef(false);
  // The menu gives the focus back to the element that had it, which a fold may just have hidden: after a pick the scroller takes it, so the
  // fold keys go on working
  const onCloseAutoFocus = (event: Event): void => {
    if (!hasPicked.current) return;
    hasPicked.current = false;
    event.preventDefault();
    scroller.current?.focus({ preventScroll: true });
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area the keyboard reaches, where the fold keys act */}
        <div ref={scroller} tabIndex={0} className="min-h-0 flex-1 overflow-auto px-6 py-4 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset">
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}><FoldItems folds={folds} onPick={() => { hasPicked.current = true; }} /></ContextMenuContent>
    </ContextMenu>
  );
}
```

Replace `PreviewPane`:

```tsx
/** The preview pane (#697): one markdown file of an activity, rendered and read only, as VS Code's Markdown: Open Preview, its sections
 * folded by heading. The group's PaneHeader reads Preview and the path; the pane's own bar shows the path. Collapsed like EditorPane while
 * another tab shows. */
export function PreviewPane({ activity, path, label, active }: PreviewPaneProps) {
  const activityId = activity.activity.id;
  const pane = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const read = usePreviewText(activityId, path, active);
  const folds = usePreviewFolds(activityId, path, scroller);
  const onLink = useLinks(activity, path, folds.reveal);
  usePendingAnchor(activityId, path, active && read.status === 'ready', read.status === 'error', folds.reveal);
  useFoldKeys(pane, active, folds);
  return (
    <section ref={pane} aria-label={label} style={{ flex: active ? '1 1 0%' : '0 0 0%', opacity: active ? 1 : 0, pointerEvents: active ? 'auto' : 'none' }} className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b px-3 text-muted-foreground text-xs">
        <span title={path} className="min-w-0 flex-1 truncate font-mono">{path}</span>
      </div>
      {read.status === 'loading' && <p className="p-3 text-muted-foreground text-xs">{t('files.loading')}</p>}
      {read.status === 'error' && <p role="alert" className="p-3 text-destructive text-xs">{read.message}</p>}
      {read.status === 'ready' && (
        <PreviewScroller scroller={scroller} folds={folds}>
          <DocMarkdown text={read.text} repository={repositoryOf(activity)} folded={folds.folded} onLink={onLink} onToggleFold={folds.toggle} />
        </PreviewScroller>
      )}
    </section>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS, with every test of `PreviewPane.test.tsx` green unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/ui/hooks/use-preview-folds.ts src/ui/components/PreviewPane.tsx test/ui/PreviewPane.fold.test.tsx test/ui/PreviewPane.fold-menu.test.tsx test/ui/PreviewPane.unfold-menu.test.tsx
git commit -m "feat: fold and unfold all sections of the preview by key and menu"
```

</details>

### Task 6: The markdown heading scanner

<details>
<summary>Task 6: The markdown heading scanner</summary>

**Files:**
- Create: `src/ui/lib/markdown-folds.ts`
- Test: `test/ui/markdown-folds.test.tsx`

**Interfaces:**
- Consumes: nothing.
- Produces: `interface LineFold { start: number; end: number }` (1-based, inclusive); `headingFolds(lines: readonly string[]): LineFold[]`; `mergeFolds(headings: readonly LineFold[], others: readonly LineFold[]): LineFold[]`.

- [ ] **Step 1: Write the failing test**

`test/ui/markdown-folds.test.tsx`:

```tsx
import { expect, test } from 'vitest';
import { headingFolds, mergeFolds } from '@/lib/markdown-folds';

const folds = (...lines: string[]): [number, number][] => headingFolds(lines).map(({ start, end }) => [start, end]);

test('an ATX heading folds to the line before the next one of its level or above, the last one to the last line', () => {
  expect(folds('# One', 'a', '## Inner', 'b', '# Two', 'c', '')).toEqual([[1, 4], [3, 4], [5, 7]]);
  expect(folds('   ### Indented', 'a')).toEqual([[1, 2]]);
  expect(folds('#Tag', 'a', '####### Seven', '    # code', 'b')).toEqual([]);
});

test('a setext heading folds from its text line; === is level 1 and --- level 2', () => {
  expect(folds('One', '===', 'a', 'Inner', '---', 'b', 'Two', '===', 'c')).toEqual([[1, 6], [4, 6], [7, 9]]);
});

test('--- is a rule, not an underline, under a blank, list, quote, table, HTML, rule or heading line', () => {
  for (const above of ['', '- item', '1. item', '> quote', '| a |', '</details>', '---']) {
    expect(folds('# One', above, '---', 'b')).toEqual([[1, 4]]);
  }
  expect(folds('# One', '## H', '---', 'b')).toEqual([[1, 4], [2, 4]]);
});

test('a heading with nothing under it has no fold', () => {
  expect(folds('# One', '', '# Two', 'a', '# Three', '')).toEqual([[3, 4]]);
  expect(folds('One', '===', '', '# Two')).toEqual([]);
});

test('a # in a fence, a comment or the front matter is no heading', () => {
  expect(folds('# One', '````sh', '# a', '```', '# b', '````', '# Two', 'c')).toEqual([[1, 6], [7, 8]]);
  expect(folds('~~~', '# a', '```', '# b', '~~~', '# Two', 'c')).toEqual([[6, 7]]);
  expect(folds('<!--', '# a', '-->', '<!-- # b -->', '# Two', 'c')).toEqual([[5, 6]]);
  expect(folds('---', '# a', 'title: x', '---', '# Two', 'c')).toEqual([[5, 6]]);
});

test('a fence opened on a list item\'s line hides its # and ends at the item\'s indent, so the headings after it still fold', () => {
  expect(folds('# One', '1. ```sh', '   # a', '   ```', '## Two', 'b', '## Three', 'c')).toEqual([[1, 8], [5, 6], [7, 8]]);
  expect(folds('# One', '10. - ~~~', '# a', '      ~~~', '## Two', 'b')).toEqual([[1, 6], [5, 6]]);
});

test('an unclosed --- on line 1 is no front matter', () => {
  expect(folds('---', '# One', 'a')).toEqual([[2, 3]]);
});

test('mergeFolds keeps the ranges that nest with the headings and drops one that overlaps either edge; on one start line the heading wins', () => {
  const headings = [{ start: 5, end: 10 }];
  const nested = [{ start: 6, end: 8 }, { start: 1, end: 12 }, { start: 11, end: 12 }, { start: 1, end: 4 }];
  expect(mergeFolds(headings, [...nested, { start: 2, end: 6 }, { start: 8, end: 11 }, { start: 5, end: 7 }])).toEqual([...headings, ...nested]);
});

test('a file with a heading on each line up to the editor\'s size cap is scanned in one pass, its folds capped at Monaco\'s limit', () => {
  const lines = Array.from({ length: 500_000 }, (_, i) => (i % 2 === 0 ? '#' : '##'));
  const headings = headingFolds(lines); // quadratic, this took minutes: the test's timeout is the check
  expect(headings).toHaveLength(5000);
  expect(headings[0]).toEqual({ start: 1, end: 2 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: `Cannot find module '@/lib/markdown-folds'`.

- [ ] **Step 3: Write minimal implementation**

`src/ui/lib/markdown-folds.ts`:

```ts
// The editor's folds of a markdown file: one per heading's section, found line by line. Pure, no Monaco import.
// ponytail: a scanner, not a parser: a heading inside a quote or a list item folds nothing, and a setext heading of several lines folds from
// its last text line. A real markdown parser is the way past both, once one is a direct dependency.

/** A fold's first and last line, 1-based and inclusive, as Monaco's FoldingRange. */
export interface LineFold { start: number; end: number }

interface Heading { start: number; last: number; level: number } // last: the heading's own last line, a setext one's underline

const MAX_LEVEL = 6;
const MAX_FOLDS = 5000; // Monaco's own limit (foldingMaximumRegions), which also bounds mergeFolds
const ATX = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// A fence can open on its list item's own line, and then closes at the item's indent, whatever its depth: marker is that prefix
const FENCE = /^ {0,3}(?<marker>(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*)(?<mark>`{3,}(?=[^`]*$)|~{3,})/;
const COMMENT = /^ {0,3}<!--/;
// What no setext underline makes a heading: a quote, a list item, HTML, indented code, a table's row
const NOT_PARAGRAPH = /^(?: {0,3}(?:>|<|[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))| {4}|\t|.*\|)/;

const isParagraph = (line: string): boolean => line.trim() !== '' && ![ATX, UNDERLINE, RULE, NOT_PARAGRAPH].some((pattern) => pattern.test(line));

// The 0-based line that closes the front matter; -1 without one, an opening --- that nothing closes included
function frontMatterEnd(lines: readonly string[]): number {
  if (lines[0]?.trimEnd() !== '---') return -1;
  return lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---');
}

interface Fence { mark: string; isInItem: boolean }

function openedFence(line: string): Fence | undefined {
  const { marker, mark } = FENCE.exec(line)?.groups ?? {};
  return mark === undefined ? undefined : { mark, isInItem: marker !== '' };
}

function closesFence(line: string, { mark, isInItem }: Fence): boolean {
  const text = line.trim();
  return (isInItem || /^ {0,3}\S/.test(line)) && text.length >= mark.length && [...text].every((char) => char === mark[0]);
}

// Whether each line is front matter, fenced code or a comment, where nothing is a heading
function skippedLines(lines: readonly string[]): boolean[] {
  const frontEnd = frontMatterEnd(lines);
  let fence: Fence | undefined;
  let isComment = false;
  return lines.map((line, i) => {
    if (i <= frontEnd) return true;
    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined;
      return true;
    }
    if (isComment) {
      isComment = !line.includes('-->');
      return true;
    }
    fence = openedFence(line);
    if (fence !== undefined) return true;
    if (!COMMENT.test(line)) return false;
    isComment = !line.includes('-->');
    return true;
  });
}

function headingAt(lines: readonly string[], skipped: readonly boolean[], i: number): Heading | undefined {
  if (skipped[i]) return undefined;
  const marks = ATX.exec(lines[i])?.[1];
  if (marks !== undefined) return { start: i + 1, last: i + 1, level: marks.length };
  if (i + 1 >= lines.length || skipped[i + 1] || !isParagraph(lines[i])) return undefined;
  const underline = UNDERLINE.exec(lines[i + 1])?.[1];
  return underline === undefined ? undefined : { start: i + 1, last: i + 2, level: underline.startsWith('=') ? 1 : 2 };
}

// Each heading's section end, read from the last heading back with the nearest start of each level: one pass, since a file may hold a heading
// on each of its lines and this runs on the UI's thread
function sectionEnds(headings: readonly Heading[], lineCount: number): number[] {
  const nextStart = Array<number>(MAX_LEVEL).fill(lineCount + 1);
  return [...headings].reverse().map(({ start, level }) => {
    const end = Math.min(...nextStart.slice(0, level)) - 1;
    nextStart[level - 1] = start;
    return end;
  }).reverse();
}

/** Each heading's section, from the heading's line to the line before the next heading of its level or above; none for an empty section, nor
 * past the first MAX_FOLDS. */
export function headingFolds(lines: readonly string[]): LineFold[] {
  const skipped = skippedLines(lines);
  const headings = lines.flatMap((_, i) => headingAt(lines, skipped, i) ?? []);
  const ends = sectionEnds(headings, lines.length);
  return headings.flatMap(({ start, last }, i) => (lines.slice(last, ends[i]).some((line) => line.trim() !== '') ? [{ start, end: ends[i] }] : [])).slice(0, MAX_FOLDS);
}

/** The headings' folds, then every other one that nests with them: Monaco drops ranges that partly overlap. On one start line the heading's
 * wins. */
export function mergeFolds(headings: readonly LineFold[], others: readonly LineFold[]): LineFold[] {
  const nests = (a: LineFold, b: LineFold): boolean =>
    a.end < b.start || b.end < a.start || (a.start < b.start && b.end <= a.end) || (b.start < a.start && a.end <= b.end);
  return [...headings, ...others.filter((other) => headings.every((heading) => nests(heading, other)))];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/lib/markdown-folds.ts test/ui/markdown-folds.test.tsx
git commit -m "feat: find a markdown file's sections by heading"
```

</details>

### Task 7: Heading folding in the editor

<details>
<summary>Task 7: Heading folding in the editor</summary>

**Files:**
- Create: `src/ui/lib/monaco-markdown.ts`
- Modify: `src/ui/monaco-internals.d.ts`, `src/ui/lib/monaco.ts:9-14`, `:30-31`, `:58-70`, `tsconfig.json` (`exclude`), `test/ui/monaco-fake.ts:149-158`
- Test: `test/ui/monaco-markdown.test.tsx`

**Interfaces:**
- Consumes: ids `'foldAll'`, `'unfoldAll'` and their labels (Task 1); `headingFolds(lines)`, `mergeFolds(headings, others)`, `LineFold` (Task 6). Existing: `onShortcutKey(shortcuts, act, accepts)` in `@/lib/dock-layout`.
- Produces: `registerMarkdownFolding(languages: Pick<typeof Monaco.languages, 'registerFoldingRangeProvider'>): void`; `attachMarkdownFolding(view: editor.IStandaloneCodeEditor, host: HTMLElement): () => void`.

- [ ] **Step 1: Confirm the real Monaco builds a text model in jsdom**

`monaco-json.test.tsx` proves that Monaco tokenizes there, not that it creates a model. This task's provider test needs one. Create `test/ui/monaco-markdown.test.tsx` with:

```tsx
import { expect, test } from 'vitest';

test('the real Monaco creates a markdown model', async () => {
  const monaco = await import('monaco-editor/esm/vs/editor/editor.api');
  const model = monaco.editor.createModel('# One\n\na', 'markdown');
  expect(model.getLinesContent()).toEqual(['# One', '', 'a']);
  model.dispose();
});
```

Run: `pnpm exec vitest run test/ui/monaco-markdown.test.tsx`
Expected: PASS
If it differs: in Step 2, replace `modelOf` with this plain model, which holds all that `computeRanges` and the provider read, and drop the `monaco` import:

```tsx
const modelOf = (text: string): editor.ITextModel => {
  const lines = text.split('\n');
  return { getLinesContent: () => lines, getLineCount: () => lines.length, getLineContent: (n: number) => lines[n - 1], getOptions: () => ({ tabSize: 4 }) } as unknown as editor.ITextModel;
};
```

- [ ] **Step 2: Write the failing test**

In `test/ui/monaco-fake.ts`, add inside `FakeEditor`, after `getAction`:

```ts
  actions: { id: string; label: string; precondition?: string; contextMenuGroupId?: string }[] = [];
  addAction(action: { id: string; label: string; precondition?: string; contextMenuGroupId?: string }): void { this.actions = [...this.actions, action]; }
  showFoldingControls?: string;
```

and replace `updateOptions`:

```ts
  updateOptions({ fontFamily, readOnly, glyphMargin, showFoldingControls }: { fontFamily?: string; readOnly?: boolean; glyphMargin?: boolean; showFoldingControls?: string }): void {
    if (fontFamily !== undefined) this.fontFamily = fontFamily;
    if (readOnly !== undefined) this.readOnly = readOnly;
    if (glyphMargin !== undefined) this.glyphMargin = glyphMargin;
    if (showFoldingControls !== undefined) this.showFoldingControls = showFoldingControls;
  }
```

Replace `test/ui/monaco-markdown.test.tsx`:

```tsx
import { fireEvent } from '@testing-library/react';
import type { editor, languages } from 'monaco-editor';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import { afterEach, expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { attachMarkdownFolding, registerMarkdownFolding } from '@/lib/monaco-markdown';
import { FakeEditor, FakeModel, resetMonacoFakes } from './monaco-fake';

afterEach(() => { resetMonacoFakes(); document.body.replaceChildren(); });

const modelOf = (text: string): editor.ITextModel => monaco.editor.createModel(text, 'markdown'); // the real one: Monaco's own ranges read it

test('the markdown provider answers the headings, the nested lists and the region markers', () => {
  const registered: { language: unknown; provider: languages.FoldingRangeProvider }[] = [];
  registerMarkdownFolding({ registerFoldingRangeProvider: (language, provider) => { registered.push({ language, provider }); return { dispose: () => undefined }; } });
  expect(registered.map(({ language }) => language)).toEqual(['markdown']);
  const model = modelOf('# One\n\n- item\n  - nested\n  - again\n\n<!-- region -->\ntext\n<!-- endregion -->\n\n## Inner\n\nb');
  const token = {} as Parameters<languages.FoldingRangeProvider['provideFoldingRanges']>[2];
  const ranges = registered[0].provider.provideFoldingRanges(model, {}, token) as languages.FoldingRange[];
  const lines = ranges.map(({ start, end }) => `${start}-${end}`);
  // The list's range takes the blank line under it: Monaco's own rule outside off-side languages
  expect(lines).toEqual(expect.arrayContaining(['1-13', '11-13', '3-6', '7-9']));
});

function attached(language: string): { view: FakeEditor; inside: HTMLElement; detach: () => void } {
  const host = document.body.appendChild(document.createElement('div'));
  const inside = host.appendChild(document.createElement('textarea'));
  const view = new FakeEditor(host, new FakeModel('# One\n\na', language), () => undefined, 'ui-monospace');
  return { view, inside, detach: attachMarkdownFolding(view as unknown as editor.IStandaloneCodeEditor, host) };
}
const press = (target: Element, code: 'BracketLeft' | 'BracketRight'): void => {
  fireEvent.keyDown(target, { key: code === 'BracketLeft' ? '{' : '}', code, ctrlKey: true, altKey: true, shiftKey: true });
};

test('a markdown editor always shows its fold controls and offers both items in the menu, only over markdown', () => {
  setLanguage('pt');
  const { view } = attached('markdown');
  expect(view.showFoldingControls).toBe('always');
  expect(view.actions.map(({ id, label, precondition }) => [id, label, precondition])).toEqual([
    ['hive.foldAll', 'recolher todas as seções', 'editorLangId == markdown'], ['hive.unfoldAll', 'expandir todas as seções', 'editorLangId == markdown'],
  ]);
  expect(new Set(view.actions.map((action) => action.contextMenuGroupId))).toEqual(new Set(['hive_folding']));
  expect(attached('typescript').view.showFoldingControls).toBeUndefined();
});

test('the keys run Monaco\'s fold all and unfold all with the focus in the editor, until it ends', () => {
  const { view, inside, detach } = attached('markdown');
  press(inside, 'BracketLeft');
  press(inside, 'BracketRight');
  expect(view.ran).toEqual(['editor.foldAll', 'editor.unfoldAll']);
  press(document.body, 'BracketLeft');
  detach();
  press(inside, 'BracketLeft');
  expect(view.ran).toHaveLength(2);
});

test('another language\'s editor leaves the keys alone', () => {
  const { view, inside } = attached('typescript');
  press(inside, 'BracketLeft');
  expect(view.ran).toEqual([]);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: `Cannot find module '@/lib/monaco-markdown'`.

- [ ] **Step 4: Write minimal implementation**

Append to `src/ui/monaco-internals.d.ts`:

```ts

// Monaco's own indentation and region folding, declared only as far as monaco-markdown.ts uses it. Lines are 1-based and inclusive.
declare module 'monaco-editor/esm/vs/editor/contrib/folding/browser/indentRangeProvider.js' {
  export interface IndentRegions { readonly length: number; getStartLineNumber(index: number): number; getEndLineNumber(index: number): number }
  export function computeRanges(model: import('monaco-editor').editor.ITextModel, offSide: boolean, markers?: { start: RegExp; end: RegExp }): IndentRegions;
}
```

`src/ui/lib/monaco-markdown.ts`:

```ts
// Markdown's folding by heading in the editor. Monaco's markdown language folds only by indentation and region markers, and it drops both
// once a registered provider answers, so the provider merges them back in.
import type * as Monaco from 'monaco-editor';
import type { editor } from 'monaco-editor';
import { computeRanges } from 'monaco-editor/esm/vs/editor/contrib/folding/browser/indentRangeProvider.js';
import { t } from '@/i18n';
import { onShortcutKey } from '@/lib/dock-layout';
import { headingFolds, type LineFold, mergeFolds } from '@/lib/markdown-folds';
import type { OperationId } from '../../types';

type Api = Pick<typeof Monaco.languages, 'registerFoldingRangeProvider'>;

const MARKDOWN = 'markdown'; // Monaco's language id
// The markers of Monaco's own markdown language (basic-languages/markdown), written again to keep this module free of its chunk
const REGION = { start: /^\s*<!--\s*#?region\b.*-->/, end: /^\s*<!--\s*#?endregion\b.*-->/ };
const FOLD_ALL = [{ id: 'foldAll', action: 'editor.foldAll' }, { id: 'unfoldAll', action: 'editor.unfoldAll' }] as const;

function monacoFolds(model: editor.ITextModel): LineFold[] {
  const regions = computeRanges(model, false, REGION);
  return Array.from({ length: regions.length }, (_, i) => ({ start: regions.getStartLineNumber(i), end: regions.getEndLineNumber(i) }));
}

/** Folds every markdown model by heading. Once per page. */
export function registerMarkdownFolding(languages: Api): void {
  languages.registerFoldingRangeProvider(MARKDOWN, {
    provideFoldingRanges: (model) => mergeFolds(headingFolds(model.getLinesContent()), monacoFolds(model)),
  });
}

/** An editor's fold all and unfold all over markdown: in its context menu, and on the Hive's keys with the focus in `host`; its fold controls
 * always shown. Returns the undo of the keys; the rest ends with the editor. */
export function attachMarkdownFolding(view: editor.IStandaloneCodeEditor, host: HTMLElement): () => void {
  const isMarkdown = (): boolean => view.getModel()?.getLanguageId() === MARKDOWN;
  const run = (action: string): void => { void view.getAction(action)?.run(); };
  if (isMarkdown()) view.updateOptions({ showFoldingControls: 'always' });
  FOLD_ALL.forEach(({ id, action }, i) => {
    view.addAction({
      id: `hive.${id}`, label: t(`shortcuts.${id}`), precondition: `editorLangId == ${MARKDOWN}`,
      contextMenuGroupId: 'hive_folding', contextMenuOrder: i, run: () => run(action),
    });
  });
  const keys = FOLD_ALL.map(({ id, action }): [string, OperationId] => [action, id]);
  return onShortcutKey(keys, run, (event) => event.target instanceof Node && host.contains(event.target) && isMarkdown());
}
```

`src/ui/lib/monaco.ts`: add the import after the `monaco-json` one, call it after `registerJson(…)`, and replace `createEditor`:

```ts
import { attachMarkdownFolding, registerMarkdownFolding } from '@/lib/monaco-markdown';
```

```ts
registerMarkdownFolding(monaco.languages);
```

```ts
/** An editor over `model` in `host` (#717): the Hive's keys passed by, ⌘S saving, a markdown one folding by heading. Its dispose leaves the
 * model to editor-models.ts. */
export function createEditor(host: HTMLElement, model: monaco.editor.ITextModel, { fontFamily, onSave, onSaveUnformatted }: EditorOptions): OpenEditor {
  const stopKeys = passHiveKeys(host);
  const editor = monaco.editor.create(host, { model, fontFamily, automaticLayout: true, scrollBeyondLastLine: false });
  addSaveActions(editor, { onSave, onSaveUnformatted });
  const stopFolding = attachMarkdownFolding(editor, host);
  return {
    editor,
    dispose: () => {
      stopKeys();
      stopFolding();
      editor.dispose();
    },
  };
}
```

In `tsconfig.json`, in `exclude`, after `"src/ui/lib/preview-folds.ts", ` add:

```json
"src/ui/lib/monaco-markdown.ts", 
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/ui/lib/monaco-markdown.ts src/ui/monaco-internals.d.ts src/ui/lib/monaco.ts tsconfig.json test/ui/monaco-fake.ts test/ui/monaco-markdown.test.tsx
git commit -m "feat: fold markdown by heading in the editor"
```

</details>

### Task 8: Fold clicks beside change marks

<details>
<summary>Task 8: Fold clicks beside change marks</summary>

Monaco folds on a click whose offset inside the line decorations column is 4px or more (`contrib/folding/browser/folding.js`). The change marks open their peek on a click anywhere in the same column, so on a changed heading both would act.

**Files:**
- Modify: `src/ui/lib/gutter-marks.ts:9-10`, `:65-70`, `src/ui/index.css:126-132`, `test/ui/monaco-fake.ts:15`, `:192-199`
- Test: `test/ui/gutter-marks.test.tsx`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `FakeEditor.clickGutter(line: number, at?: { offsetX?: number; hasFoldControl?: boolean; isBare?: boolean }): void`.

- [ ] **Step 1: Write the failing test**

In `test/ui/monaco-fake.ts`, replace the `MouseListener` type, `clickGutter` and `clickGlyph`:

```ts
type MouseListener = (event: { target: { type: number; position: Position | null; element: HTMLElement | null; detail: { offsetX: number } } }) => void;
```

```ts
  /** What a click on the gutter's mark column at `line` does, `offsetX` px into it; hasFoldControl: the line shows Monaco's fold icon there;
   * isBare: the line has no decoration, so Monaco's target is its row, beside one that has a fold icon. */
  clickGutter(line: number, { offsetX = 0, hasFoldControl = false, isBare = false }: { offsetX?: number; hasFoldControl?: boolean; isBare?: boolean } = {}): void {
    const lines = document.createElement('div');
    const row = lines.appendChild(document.createElement('div'));
    const mark = document.createElement('div');
    mark.className = 'cldr';
    if (!isBare) row.append(mark);
    const element = isBare ? row : mark;
    const iconRow = isBare ? lines.appendChild(document.createElement('div')) : row;
    if (hasFoldControl || isBare) iconRow.appendChild(document.createElement('div')).className = 'cldr codicon codicon-folding-expanded';
    for (const listener of this.mouse) listener({ target: { type: GUTTER_LINE_DECORATIONS, position: { lineNumber: line, column: 1 }, element, detail: { offsetX } } });
  }
  /** What a click on the glyph margin at `line` does (#980). */
  clickGlyph(line: number): void {
    for (const listener of this.mouse) listener({ target: { type: GUTTER_GLYPH_MARGIN, position: { lineNumber: line, column: 1 }, element: null, detail: { offsetX: 0 } } });
  }
```

In `test/ui/gutter-marks.test.tsx`, add at the end:

```tsx
test('on a changed line with a fold control, a click on the control opens no peek and one on the bar does', async () => {
  const { view } = attached(CHANGED);
  await vi.waitFor(() => expect(view.decorations).toHaveLength(3));
  view.clickGutter(2, { offsetX: 4, hasFoldControl: true });
  expect(view.shownZones()).toEqual([]);
  view.clickGutter(2, { offsetX: 3, hasFoldControl: true });
  expect(view.shownZones()).toHaveLength(1);
});

test('on a changed line with no fold control the whole column opens the peek', async () => {
  const { view } = attached(CHANGED);
  await vi.waitFor(() => expect(view.decorations).toHaveLength(3));
  view.clickGutter(2, { offsetX: 9 });
  expect(view.shownZones()).toHaveLength(1);
});

test('a click on a line with no decoration opens the peek, another line\'s fold control notwithstanding', async () => {
  const { view } = attached(CHANGED);
  await vi.waitFor(() => expect(view.decorations).toHaveLength(3));
  view.clickGutter(2, { offsetX: 9, isBare: true });
  expect(view.shownZones()).toHaveLength(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:affected`
Expected: FAIL: the first new test finds one zone after the click on the control.

- [ ] **Step 3: Write minimal implementation**

`src/ui/lib/gutter-marks.ts`: add after `MARK_CLASS`:

```ts
const FOLD_CLICK_PX = 4; // from here into the column Monaco's folding takes the click (contrib/folding/browser/folding.js)

// Whether a click in the marks' column is on its line's fold control, which shares it: that one folds and opens no peek
function isFoldClick({ element, detail }: Pick<editor.IMouseTargetMargin, 'element' | 'detail'>): boolean {
  const row = element?.closest('.cldr')?.parentElement; // an undecorated line's own row is the target: its parent holds every line
  if (!element || !row || detail.offsetX - element.offsetLeft < FOLD_CLICK_PX) return false;
  return row.querySelector('[class*="codicon-folding-"]') !== null;
}
```

Replace the `clicks` listener:

```ts
  const clicks = view.onMouseDown(({ target }) => {
    if (target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS || isFoldClick(target)) return;
    const index = changeAt(changes, target.position.lineNumber, lineCount());
    if (index === -1 || shownBase === undefined) return;
    peek?.close();
    peek = openPeek(monaco, view, { changes, index, baseText: shownBase, flush }, () => { peek = undefined; });
  });
```

`src/ui/index.css`: in the `::before` rules of `.hive-change-add` / `.hive-change-modify` and of `.hive-change-delete`, change `left: 3px` to `left: 0`, and end the comment above them with:

```css
   At the column's left edge: from 4px on, Monaco's fold control takes the click. */
```

(the present comment's closing `*/` moves to that line).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/lib/gutter-marks.ts src/ui/index.css test/ui/monaco-fake.ts test/ui/gutter-marks.test.tsx
git commit -m "fix: fold a changed heading without opening its change peek"
```

</details>

## Self-review notes

Checked by reading only; no test, lint or build was run.

- **Spec coverage:** configuration, types and shortcuts: Task 1. `rehype-fold.ts`: Task 2. `preview-folds.ts`, `CenterGroup.tsx`, `use-file-opener.ts`: Task 3. `FoldHeading.tsx`, `DocMarkdown.tsx`, `MermaidDiagram.tsx`: Task 4. Fold all, focus, keys, menu, anchors and footnotes: Task 5. `markdown-folds.ts`: Task 6. `monaco-markdown.ts`, `monaco.ts`: Task 7. `gutter-marks.ts`, `index.css`: Task 8. Copy in both languages: Tasks 1 and 4, held by `test/i18n.test.ts`.
- **Checked against the code:** Monaco's 4px fold offset and its `offsetLeft` base, the ids `editor.foldAll` and `editor.unfoldAll`, the signature of `computeRanges` and the ranges it gives a nested list, the option `showFoldingControls`, and the order and contiguity the registry's tests require.
- **Fixed while checking:** the list range Task 7 expects includes the blank line under it; Task 5's inactive pane is asserted by the `hidden` attribute, since an inactive pane has no opacity; the plugin's look-ahead stops at the first node with content.
- **Fixed after the review:** `FoldHeading`'s prop is `onToggleFold`, since `onToggle` is React's own on every element (Task 4); `isFoldClick` finds the line's row from the clicked decoration, so an undecorated line never reads another line's fold icon (Task 8). The reviewer's rounds ended there: these two fixes were checked by reading only.
- **Changed by the build's reviews:** `markdown-folds.ts` reads a fence opened on a list item's line, scans in one pass and caps its folds at 5,000; the preview's menu gives the focus to the scroller after a pick; `ShortcutMapDialog.test.tsx` gained the new section title. The steps above show the code as built.
- **By hand, at the end of the build:** the spec's `## Done` items that jsdom cannot show: the toggle's place in the padding, the gutter's controls and the bar's place beside them.

Questions answered as `assumed`:

- The two shortcuts are listed in Settings from Task 1 on, before Tasks 5 and 7 make them act: the branch ships as one.
- `showFoldingControls` and the two actions are set by `attachMarkdownFolding`, which `createEditor` calls, instead of inside `createEditor`: `monaco.ts` starts Monaco's worker on import, so its tests mock it, and this way both are tested.
- A store entry holds its activity id beside the key: a local activity's id contains `:`, so the id cannot be read back from the key.
- A line holding `|` counts as a table row, and a line that starts with `<` as HTML, so a `---` under either is a rule. A setext heading with a `|` in its text gets no fold.
- The fold hooks go to `use-preview-folds.ts` from the start, since `PreviewPane` would pass 50 lines otherwise.
