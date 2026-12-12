// The file paths a line of a worker's terminal shows (#258), for the terminal window's link provider: a relative path with a `/` or a file
// extension, or an absolute one, with an optional :line or :line:col. Pure, so node:test covers it; xterm-setup.ts wires it to xterm.

/** One path found in a line: its text, its optional position, and its span in the line (start inclusive, end exclusive). */
export interface FileLink {
  path: string;
  line?: number;
  col?: number;
  start: number;
  end: number;
}

// Never right after a path character, a `:` or a `/`, so a URL's host and path (`https://x/a.md`) never start a match. The last character
// is not a `.`, so a sentence's full stop stays outside.
const CANDIDATE = /(?<![\w.~@+\-/:])(\/?(?:[\w.~@+-]+\/)*[\w.~@+-]*[\w~@+-])(?::(\d+)(?::(\d+))?)?/g;
const EXTENSION = /\.[A-Za-z][A-Za-z0-9]*$/;

// A plain word is no path: it needs a `/` (relative or absolute) or an extension after a name.
const looksLikeFile = (path: string): boolean => path.includes('/') || EXTENSION.test(path);

/** Every path in `text`, in order. Links are not checked against the disk: a miss answers 404 on click and nothing opens. */
export function findFileLinks(text: string): FileLink[] {
  return [...text.matchAll(CANDIDATE)].flatMap((match) => {
    const [whole, path, line, col] = match;
    if (!looksLikeFile(path)) return [];
    const at = { ...(line ? { line: Number(line) } : {}), ...(line && col ? { col: Number(col) } : {}) };
    return [{ path, ...at, start: match.index, end: match.index + whole.length }];
  });
}

/** A row of the terminal's buffer: its text padded to the grid's width, and whether xterm soft-wrapped it from the row above. */
export interface BufferRow {
  text: string;
  isWrapped: boolean;
}

/** The text a path may span (#1143) and, for each of its characters, the cell it shows in (x and y 1-based, as xterm's ranges are). */
export interface LogicalLine {
  text: string;
  cells: { x: number; y: number }[];
}

/** The most rows one logical line spans, so a hover never walks a long blob without spaces through the whole buffer. */
export const MAX_JOINED_ROWS = 8;

// A TUI hard-wraps its own text short of the grid's edge (Claude Code indents its messages), so a row counts as full this near it
const FULL_ROW_SLACK = 4;
const PATH_CHAR = /[\w.~@+\-/]/;

// Where `lower` continues `upper`: the first column read (0 on a soft wrap, past the indent on a hard break), undefined when it does not.
// A hard break joins only a full row whose last word has a `/` and a next row that, past its indent, starts with a path character.
// ponytail: a full row that ends a whole path and a next row that starts a word still join, and that path loses its link; read the TUI's
// own wrap width if that ever shows
function continuation(upper: BufferRow, lower: BufferRow, cols: number): number | undefined {
  if (lower.isWrapped) return 0;
  const end = upper.text.trimEnd();
  const lastWord = end.slice(end.lastIndexOf(' ') + 1);
  const indent = lower.text.length - lower.text.trimStart().length;
  const isFull = end.length >= cols - FULL_ROW_SLACK;
  return isFull && lastWord.includes('/') && PATH_CHAR.test(end.at(-1) ?? '') && PATH_CHAR.test(lower.text.charAt(indent)) ? indent : undefined;
}

/** The logical line row `y` belongs to: the rows soft-wrapped or hard-broken into it, at most MAX_JOINED_ROWS, always row `y` among them. */
export function logicalLine(rowAt: (y: number) => BufferRow | undefined, y: number, cols: number): LogicalLine {
  const joinBelow = (upperY: number): number | undefined => {
    const upper = rowAt(upperY);
    const lower = rowAt(upperY + 1);
    return upper && lower ? continuation(upper, lower, cols) : undefined;
  };
  let top = y;
  while (y - top < MAX_JOINED_ROWS - 1 && joinBelow(top - 1) !== undefined) top -= 1;
  const starts = [0];
  for (let from = joinBelow(top); from !== undefined && starts.length < MAX_JOINED_ROWS; from = joinBelow(top + starts.length - 1)) {
    starts.push(from);
  }
  const pieces = starts.map((start, i) => {
    const text = rowAt(top + i)?.text ?? '';
    // a soft wrap keeps the row's trailing blanks, which are real spaces of the line; a hard break's padding is not
    const kept = (starts[i + 1] === 0 ? text : text.trimEnd()).slice(start);
    return { text: kept, cells: Array.from({ length: kept.length }, (_, k) => ({ x: start + k + 1, y: top + i })) };
  });
  return { text: pieces.map((piece) => piece.text).join(''), cells: pieces.flatMap((piece) => piece.cells) };
}
