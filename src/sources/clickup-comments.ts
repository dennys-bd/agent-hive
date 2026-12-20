// ClickUp comment segments to Markdown (#1244): the counterpart of adf.ts for ClickUp, whose comments are a Quill-style list of
// segments. A line's block (header, list, quote, code) comes from the attributes of the "\n" that ends it. A comment is remote
// input: every segment and attribute is checked before it is read, and nothing it holds reaches the Markdown unescaped.
import { escapeLineStarts, escapeText, fenced, inlineCode, MAX_DEPTH, safeHref } from './adf.js';

type Rec = Record<string, unknown>;
interface Line { segs: Rec[]; attrs: Rec }
interface Group { key: string; lines: Line[] }

const LIST_KINDS = new Set(['bullet', 'ordered', 'checked', 'unchecked']);
const TABLE_EMBED = 'table-embed';
const TRAILING = new Set('.,;:!?\'"*_~');
/** A table lists its rows and columns apart from its cells, so a few bytes could ask for millions of empty ones. */
const MAX_CELLS = 5000;
const MAX_LANGUAGE = 32;
const WHOLE = new Set<unknown>(['image', 'tag']);
const MAX_HEADER = 6;
/** An empty item right under a text line would read as a setext underline and turn that line into a heading. */
const EMPTY_ITEM = '&nbsp;';

const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const has = (value: unknown): boolean => value !== undefined && value !== null && value !== false;
const attrsOf = (seg: Rec): Rec => (isRec(seg.attributes) ? seg.attributes : {});
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
// the app reads GFM, where `~` opens a strikethrough; a typed `<https://…>` would be a link, even inside a link's label
const escapeMarks = (text: string): string => escapeText(text).replace(/[~<]/g, '\\$&');

/** What GFM would link by itself: `http(s)://` or `www.`, in any case, up to a space, a backslash, a backtick, an angle bracket or a
 * square bracket with no pair. */
const BARE_URL = /((?:(?<![a-z])https?:\/\/|(?<![^\s*_~([\]])www\.)[^\s\p{Cc}<>\\`[\]]*(?:\[[^\s\p{Cc}<>\\`[\]]*\][^\s\p{Cc}<>\\`[\]]*)*)/iu;

/** A bare URL is written as a link: escaped, or with a hard break after it, the backslash would become part of the address. Not for
 * a link's label or an image's alt, where a URL is only text. */
const escapeGfm = (text: string): string => text.split(BARE_URL).map((part, index) => (index % 2 === 1 ? autolink(part) : escapeMarks(part))).join('');

/** The punctuation that closes a sentence stays outside, and so does a `)` the URL never opened, as GFM reads a bare URL. Angle
 * brackets take no address without a scheme, so `www.` gets a whole link; a `|` would end a table's cell. */
function autolink(run: string): string {
  let end = run.length;
  let unopened = run.split(')').length - run.split('(').length;
  while (TRAILING.has(run[end - 1]) || (run[end - 1] === ')' && unopened > 0)) {
    if (run[end - 1] === ')') unopened -= 1;
    end -= 1;
  }
  const url = run.slice(0, end);
  const scheme = /^https?:\/\//i.exec(run)?.[0];
  if (end <= (scheme ?? 'www.').length) return escapeMarks(run);
  const address = url.replace(/\|/g, '%7C');
  return (scheme ? `<${address}>` : `[${escapeMarks(url)}](${safeHref(`http://${address}`)})`) + escapeMarks(run.slice(end));
}

/** What GFM adds to the block starts adf.ts handles: a setext underline and a table's row or delimiter. */
function escapeStart(text: string): string {
  // adf.ts escapes a leading `<`, which here only ever opens a bare URL's brackets
  const line = text.trimStart().startsWith('<') ? text.trimStart() : escapeLineStarts(text);
  return /^(=|\||:-)/.test(line) ? `\\${line}` : line;
}

export function commentToMarkdown(segments: unknown): string {
  if (!Array.isArray(segments)) return '';
  return grouped(toLines(segments)).map(renderGroup).filter((block) => block !== '').join('\n\n');
}

/** An embed, or a segment with no text, is one piece; an empty text with no type holds nothing. */
const isWhole = (seg: Rec): boolean => WHOLE.has(seg.type) || typeof seg.text !== 'string' || (seg.text === '' && typeof seg.type === 'string');

/** The "\n" ends the line before it and its attributes are the line's; a last line with no "\n" is plain. A table is a line of its
 * own, and the "\n" right after it only ends it. */
function toLines(segments: unknown[]): Line[] {
  const lines: Line[] = [];
  let current: Rec[] = [];
  let endsTable = false;
  const push = (attrs: Rec): void => {
    if (!endsTable || current.length > 0) lines.push({ segs: current, attrs });
    current = [];
    endsTable = false;
  };
  for (const seg of segments) {
    if (!isRec(seg)) continue;
    if (seg.type === TABLE_EMBED) {
      if (current.length > 0) push({});
      lines.push({ segs: [seg], attrs: {} });
      endsTable = true;
    } else if (isWhole(seg)) current.push(seg);
    else {
      String(seg.text).replace(/\r/g, '').split('\n').forEach((part, index) => {
        if (index > 0) push(attrsOf(seg));
        if (part !== '') current.push({ type: seg.type, text: part, attributes: seg.attributes });
      });
    }
  }
  if (current.length > 0) push({});
  return lines;
}

const headerLevel = (attrs: Rec): number | undefined =>
  typeof attrs.header === 'number' && Number.isInteger(attrs.header) && attrs.header >= 1 && attrs.header <= MAX_HEADER ? attrs.header : undefined;
const listKind = (attrs: Rec): string | undefined => (typeof attrs.list === 'string' && LIST_KINDS.has(attrs.list) ? attrs.list : undefined);
const indentOf = (attrs: Rec): number => (typeof attrs.indent === 'number' && Number.isInteger(attrs.indent) && attrs.indent > 0 ? Math.min(attrs.indent, MAX_DEPTH) : 0);
const isTable = (line: Line): boolean => line.segs.length === 1 && line.segs[0].type === TABLE_EMBED;

function codeLanguage(attrs: Rec): string {
  const value = attrs['code-block'];
  const language = isRec(value) ? value['code-block'] : value;
  return typeof language === 'string' && language.length <= MAX_LANGUAGE ? language : '';
}

/** Header and table lines are blocks of their own (the index keeps them apart); the rest merge with the lines beside them. */
function keyOf(line: Line, index: number): string {
  const { attrs } = line;
  if (has(attrs['code-block'])) return `code:${codeLanguage(attrs)}`;
  if (headerLevel(attrs) !== undefined) return `header:${index}`;
  const kind = listKind(attrs);
  if (kind !== undefined) return kind === 'ordered' ? 'ordered' : 'bullet';
  if (has(attrs.blockquote)) return 'quote';
  return isTable(line) ? `table:${index}` : 'plain';
}

function grouped(lines: Line[]): Group[] {
  const groups: Group[] = [];
  lines.forEach((line, index) => {
    const key = keyOf(line, index);
    const last = groups[groups.length - 1];
    const nested = (key === 'ordered' || key === 'bullet') && indentOf(line.attrs) > 0 && (last?.key === 'ordered' || last?.key === 'bullet');
    if (last && (nested || last.key === key)) last.lines.push(line);
    else groups.push({ key, lines: [line] });
  });
  return groups;
}

function renderGroup({ key, lines }: Group): string {
  if (key.startsWith('code:')) return fenced(lines.map((line) => rawText(line.segs)).join('\n'), key.slice('code:'.length));
  if (key.startsWith('header:')) return heading(lines[0]);
  if (key === 'ordered' || key === 'bullet') return list(lines);
  if (key === 'quote') return paragraphs(lines).split('\n').map((line) => (line === '' ? '>' : `> ${line}`)).join('\n');
  if (key.startsWith('table:')) return table(lines[0].segs[0]);
  return paragraphs(lines);
}

/** Code is raw: no marks, no escaping; an embed in it reads as its label. */
const rawText = (segs: Rec[]): string => segs.map(label).join('');

function label(seg: Rec): string {
  if (seg.type === 'tag') return `@${mentionName(seg)}`;
  if (seg.type === 'image') return altOf(seg) || '[image]';
  if (typeof seg.text === 'string' && seg.text !== '') return seg.text;
  return typeof seg.type === 'string' ? `[${oneLine(seg.type)}]` : '';
}

/** Neighbouring non-blank lines get a hard break; blank lines stay, except at the two ends, and nothing breaks before one. */
function paragraphs(lines: Line[]): string {
  const texts = lines.map((line) => escapeStart(inline(line.segs)).trimEnd());
  const first = texts.findIndex((text) => text !== '');
  if (first < 0) return '';
  let end = texts.length;
  while (texts[end - 1] === '') end -= 1;
  const kept = texts.slice(first, end);
  return kept.map((text, index) => (index === kept.length - 1 ? text : `${text}${text !== '' && kept[index + 1] !== '' ? '\\' : ''}\n`)).join('');
}

/** One line, and a closing `#` escaped, since the parser strips a heading's closing hashes. */
function heading(line: Line): string {
  const text = inline(line.segs).trim();
  const body = text.endsWith('#') ? `${text.slice(0, -1)}\\#` : text;
  return `${'#'.repeat(headerLevel(line.attrs) ?? 1)} ${body}`.trimEnd();
}

/** Items nest by indent, padded to the parent's content offset, and ordered items are numbered per level. The levels are the source's
 * indents still open, so an indent that skips a level nests once and its siblings stay siblings. */
function list(lines: Line[]): string {
  const open: Array<{ indent: number; offset: number; number: number }> = [];
  return lines.map(({ segs, attrs }) => {
    const indent = indentOf(attrs);
    let previous = 0;
    for (let top = open.at(-1); top && top.indent >= indent; top = open.at(-1)) {
      previous = top.number;
      open.pop();
    }
    const pad = ' '.repeat(open.reduce((sum, level) => sum + level.offset, 0));
    const kind = listKind(attrs);
    const number = kind === 'ordered' ? previous + 1 : 0;
    const marker = kind === 'ordered' ? `${number}. ` : kind === 'checked' ? '- [x] ' : kind === 'unchecked' ? '- [ ] ' : '- ';
    open.push({ indent, number, offset: kind === 'ordered' ? marker.length : 2 });
    return `${pad}${marker}${escapeStart(inline(segs)).trimEnd() || EMPTY_ITEM}`;
  }).join('\n');
}

function table(seg: Rec): string {
  const embed = seg[TABLE_EMBED];
  if (!isRec(embed) || !Array.isArray(embed.rows) || !Array.isArray(embed.columns) || !isRec(embed.cells) || embed.rows.length === 0 || embed.columns.length === 0 || embed.rows.length * embed.columns.length > MAX_CELLS) {
    return escapeMarks(`[${TABLE_EMBED}]`);
  }
  const { cells, columns, rows } = embed as { cells: Rec; columns: unknown[]; rows: unknown[] };
  const grid = rows.map((_, row) => columns.map((__, column) => cell(cells, `${row + 1}:${column + 1}`)));
  const render = (values: string[]): string => `| ${values.join(' | ')} |`;
  return [render(grid[0]), render(grid[0].map(() => '---')), ...grid.slice(1).map(render)].join('\n');
}

/** A cell's lines go through the inline rendering and join by a space; a `|` is escaped, in code too. */
function cell(cells: Rec, key: string): string {
  const value = Object.hasOwn(cells, key) ? cells[key] : undefined;
  const content = isRec(value) && Array.isArray(value.content) ? value.content : [];
  const segments = content.filter(isRec).map(insertToSegment);
  const text = toLines(segments).map((line) => inline(line.segs.map(withoutSplitCode)).trim()).filter((line) => line !== '').join(' ');
  return text.replace(/\|/g, '\\|');
}

/** GFM cannot hold `\|` in a cell's code: the pipe would end the cell, so that code reads as plain text. */
const withoutSplitCode = (seg: Rec): Rec =>
  typeof seg.text === 'string' && seg.text.includes('\\|') ? { ...seg, attributes: { ...attrsOf(seg), code: false } } : seg;

/** A cell holds Quill inserts: a string, or an embed as an object keyed by its type. */
function insertToSegment({ insert, attributes }: Rec): Rec {
  if (!isRec(insert)) return { text: insert, attributes };
  const type = Object.keys(insert)[0];
  return type === undefined ? {} : { type, [type]: insert[type], attributes };
}

/** A `!` right before a link would read back as an image, so it is escaped there. */
function inline(segs: Rec[]): string {
  const parts = segs.map(inlineSeg).filter((part) => part !== '');
  return parts.map((part, index) => (part.endsWith('!') && parts[index + 1]?.startsWith('[') ? `${part.slice(0, -1)}\\!` : part)).join('');
}

function inlineSeg(seg: Rec): string {
  if (seg.type === 'image') return image(seg);
  if (seg.type === 'tag') return mention(seg);
  if (typeof seg.text === 'string' && seg.text !== '') return textRun(seg.text, attrsOf(seg));
  return escapeMarks(label(seg));
}

function altOf(seg: Rec): string {
  const { alt } = attrsOf(seg);
  return typeof alt === 'string' ? oneLine(alt) : '';
}

function image(seg: Rec): string {
  const alt = altOf(seg);
  const url = safeHref(isRec(seg.image) ? seg.image.url : seg.image);
  if (url === undefined) return escapeGfm(alt === '' ? '[image]' : alt);
  return `![${escapeMarks(alt)}](${url})`;
}

const mention = (seg: Rec): string => `@${escapeMarks(mentionName(seg))}`;

/** The name comes from the user, then from the segment's text; a leading `@` is not doubled. */
function mentionName(seg: Rec): string {
  const names = [isRec(seg.user) ? seg.user.username : undefined, seg.text];
  return names.map((value) => (typeof value === 'string' ? oneLine(value).replace(/^@+/, '') : '')).find((value) => value !== '') ?? 'unknown';
}

/** Marks nest link, strikethrough, bold, italic; code replaces bold and italic. The edge spaces stay outside, since a delimiter beside a space neither opens nor closes. */
function textRun(text: string, attrs: Rec): string {
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  if (start >= end) return escapeGfm(text);
  const core = text.slice(start, end);
  const href = safeHref(attrs.link);
  let out = href === undefined ? escapeGfm(core) : escapeMarks(core);
  if (attrs.code === true) out = inlineCode(core);
  else {
    if (attrs.italic === true) out = `_${out}_`;
    if (attrs.bold === true) out = `**${out}**`;
  }
  if (attrs.strike === true) out = `~~${out}~~`;
  if (href !== undefined) out = `[${out}](${href})`;
  return text.slice(0, start) + out + text.slice(end);
}
