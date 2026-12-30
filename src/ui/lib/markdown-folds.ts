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
