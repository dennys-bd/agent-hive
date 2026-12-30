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
