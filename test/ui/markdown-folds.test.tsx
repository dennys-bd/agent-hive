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
