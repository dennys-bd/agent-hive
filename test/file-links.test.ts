import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findFileLinks, logicalLine, MAX_JOINED_ROWS } from '../src/ui/lib/file-links.js';

test('findFileLinks finds relative paths with a / or an extension and absolute ones, with :line and :line:col, and their span (#258)', () => {
  assert.deepEqual(findFileLinks('edit src/a.ts now'), [{ path: 'src/a.ts', start: 5, end: 13 }]);
  assert.deepEqual(findFileLinks('see docs/x.md:42.'), [{ path: 'docs/x.md', line: 42, start: 4, end: 16 }], 'the full stop stays outside');
  assert.deepEqual(findFileLinks('at /abs/p.ts:3:7'), [{ path: '/abs/p.ts', line: 3, col: 7, start: 3, end: 16 }]);
  assert.deepEqual(findFileLinks('(`src/b.tsx`)'), [{ path: 'src/b.tsx', start: 2, end: 11 }], 'quotes and brackets are not part of it');
  assert.deepEqual(findFileLinks('README.md and lib/'), [{ path: 'README.md', start: 0, end: 9 }], 'an extension is enough; a bare folder name is a word');
});

test('findFileLinks skips URLs, plain words, times and version numbers (#258)', () => {
  assert.deepEqual(findFileLinks('open https://github.com/acme/r/blob/main/src/a.ts or http://localhost:47821/x.md'), []);
  assert.deepEqual(findFileLinks('plain words, 12:30 and v1.2.3'), []);
});

// Rows as the buffer gives them (1-based y), each padded to the grid's width as translateToString(false) reads it
const rows = (cols: number, lines: readonly (string | { text: string; wrapped: true })[]) => (y: number) => {
  const line = lines[y - 1];
  if (line === undefined) return undefined;
  const text = typeof line === 'string' ? line : line.text;
  return { text: text.padEnd(cols), isWrapped: typeof line !== 'string' };
};

test('logicalLine joins a soft-wrapped row and maps each character to its cell (#1143)', () => {
  const at = rows(10, ['see /abs/a', { text: 'b/c.ts ok', wrapped: true }]);
  const joined = logicalLine(at, 2, 10);
  assert.equal(joined.text.trimEnd(), 'see /abs/ab/c.ts ok');
  assert.deepEqual(joined.cells[4], { x: 5, y: 1 });
  assert.deepEqual(joined.cells[10], { x: 1, y: 2 });
  assert.deepEqual(logicalLine(at, 1, 10).text, joined.text, 'the same line from either row');
});

test('logicalLine joins a TUI hard break on a full row and leaves the indent out (#1143)', () => {
  const at = rows(20, ['⏺ /Users/x/.hive/wor', '  ktrees/a/S.md', '  done']);
  const joined = logicalLine(at, 2, 20);
  assert.equal(joined.text.trimEnd(), '⏺ /Users/x/.hive/worktrees/a/S.md');
  assert.deepEqual(joined.cells[20], { x: 3, y: 2 }, 'the first character after the indent');
  assert.equal(logicalLine(at, 3, 20).text.trimEnd(), '  done', 'a row that is not full ends the line');
});

test('logicalLine does not join a row that is not full, nor a full row whose last word is no path (#1143)', () => {
  assert.equal(logicalLine(rows(20, ['edit src/a.ts', '  next/thing']), 1, 20).text.trimEnd(), 'edit src/a.ts');
  assert.equal(logicalLine(rows(20, ['some words that fill', '  src/a.ts']), 2, 20).text.trimEnd(), '  src/a.ts');
  assert.equal(logicalLine(rows(20, ['some path /a/b/c/d/e', '   ', 'x']), 1, 20).text.trimEnd(), 'some path /a/b/c/d/e', 'a blank row ends it');
});

test('logicalLine spans at most MAX_JOINED_ROWS rows (#1143)', () => {
  const lines = Array.from({ length: 12 }, (_, i) => (i === 0 ? '/aaaa' : { text: 'aaaaa', wrapped: true as const }));
  const at = rows(5, lines);
  assert.equal(logicalLine(at, 1, 5).text.length, 5 * MAX_JOINED_ROWS);
  const middle = logicalLine(at, 10, 5);
  assert.equal(middle.text.length, 5 * MAX_JOINED_ROWS);
  assert.ok(middle.cells.some((cell) => cell.y === 10), 'the row asked for is always in its line');
});
