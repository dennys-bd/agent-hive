// Text edits of a template (#311, node 1.2 of #309): insert, replace and remove a chain, move a block, list a variable in the header and take it out. Each edits whole lines (or the header's yaml Document) and answers the new text with its parse and map, so the editor reloads
// from one place. Node-free, like src/template.ts.
import { type Document, isMap, isNode, isScalar, isSeq, type Pair, parseDocument, type YAMLMap } from 'yaml';
import { type ChainSpec, chainMarkers, conditionProblem } from './template-condition.js';
import { buildMap, type MapBlock, type TemplateMap } from './template-map.js';
import { hasTier } from './template-tier.js';
import { type ParsedTemplate, parseTemplate, splitHeader, type TemplateError } from './template.js';
import type { Tier } from './types.js';

export type EditResult = { ok: true; text: string; parsed: ParsedTemplate; map: TemplateMap } | { ok: false; error: TemplateError };

type ChainBlock = Extract<MapBlock, { kind: 'chain' }>;

interface Source {
  text: string;
  lines: string[]; // each keeps its own line ending, so an edit never rewrites a line it did not touch
  eol: string; // the ending of a new line: \r\n when the text has one
  parsed: ParsedTemplate;
  map: TemplateMap;
}

type Change = (source: Source) => string | string[] | TemplateError;

const LINE_WITH_ENDING = /[^\n]*\n|[^\n]+$/g;
const ENDING = /\r?\n$/;
const NO_LINE = 1; // an error with no line of its own points at the file's start
const FENCE = '---';

// Edits read structure only, so the map is built without a catalogue.
function answer(text: string): EditResult {
  const parsed = parseTemplate(text);
  const map = buildMap(parsed);
  const [error] = [...parsed.errors, ...map.errors];
  return error === undefined ? { ok: true, text, parsed, map } : { ok: false, error };
}

function load(text: string): Source | TemplateError {
  const loaded = answer(text);
  if (!loaded.ok) return loaded.error;
  return { text, lines: text.match(LINE_WITH_ENDING) ?? [], eol: text.includes('\r\n') ? '\r\n' : '\n', parsed: loaded.parsed, map: loaded.map };
}

// Lines that moved or were dropped may meet without an ending, and the last one may carry one the text never had: only the seams change.
function joinLines(lines: string[], source: Source): string {
  const endsWithNewline = source.text.endsWith('\n');
  return lines
    .map((line, index) => {
      if (index < lines.length - 1) return ENDING.test(line) ? line : line + source.eol;
      if (!endsWithNewline) return line.replace(ENDING, '');
      return ENDING.test(line) ? line : line + source.eol;
    })
    .join('');
}

// One path for every edit: refuse a text with errors, change it, refuse a result with errors, never throw.
function edit(text: string, change: Change): EditResult {
  const source = load(text);
  if ('message' in source) return { ok: false, error: source };
  try {
    const changed = change(source);
    if (Array.isArray(changed)) return answer(joinLines(changed, source));
    return typeof changed === 'string' ? answer(changed) : { ok: false, error: changed };
  } catch (err) {
    // yaml's setIn throws on a path through a scalar; an edit answers an error instead
    return { ok: false, error: { line: NO_LINE, message: err instanceof Error ? err.message : String(err) } };
  }
}

// Lines from..to (1-based, inclusive) replaced by the given ones; to = from - 1 inserts before from.
const splice = (lines: string[], from: number, to: number, inserted: string[]): string[] => [
  ...lines.slice(0, from - 1),
  ...inserted,
  ...lines.slice(to),
];

const lastLine = (source: Source): number => source.lines.length;

function childLists(block: MapBlock): MapBlock[][] {
  if (block.kind === 'heading') return [block.children];
  return block.kind === 'chain' ? block.branches.map((branch) => branch.children) : [];
}

// The block starting at line, with its siblings: the movable blocks that share its parent (the introduction never moves).
function findBlock(blocks: MapBlock[], line: number): { block: MapBlock; siblings: MapBlock[] } | undefined {
  const siblings = blocks.filter((block) => block.kind !== 'introduction');
  const block = siblings.find((candidate) => candidate.line === line);
  if (block !== undefined) return { block, siblings };
  for (const list of siblings.flatMap(childLists)) {
    const found = findBlock(list, line);
    if (found !== undefined) return found;
  }
  return undefined;
}

function chainAt(source: Source, line: number): ChainBlock | TemplateError {
  const block = findBlock(source.map.blocks, line)?.block;
  return block?.kind === 'chain' ? block : { line, message: `no chain starts at line ${line}` };
}

function chainProblem(chain: ChainSpec): string | undefined {
  if (chain.branches.length === 0) return 'a chain needs at least one condition';
  if (chain.branches.some((condition) => condition.terms.length === 0)) return 'a condition needs at least one term';
  return chain.branches.map(conditionProblem).find((problem) => problem !== undefined);
}

/** An empty chain, its markers only, before line; the line after the body's last appends. */
export function insertChain(text: string, line: number, chain: ChainSpec): EditResult {
  return edit(text, (source) => {
    const first = source.parsed.bodyLine;
    const after = lastLine(source) + 1;
    if (line < first || line > after) return { line, message: `a chain goes before a body line, ${first} to ${after}` };
    const problem = chainProblem(chain);
    return problem === undefined ? splice(source.lines, line, line - 1, chainMarkers(chain).map((marker) => marker + source.eol)) : { line, message: problem };
  });
}

/** The chain's marker lines go; every branch's text stays, in order. */
export function removeChain(text: string, line: number): EditResult {
  return edit(text, (source) => {
    const chain = chainAt(source, line);
    if ('message' in chain) return chain;
    const markers = new Set([...chain.branches.map((branch) => branch.line), chain.endLine]);
    return source.lines.filter((_, index) => !markers.has(index + 1));
  });
}

interface HeldBranch {
  line: number;
  marker: string;
  body: string[];
}

// What each branch holds: the lines between its marker and the next one.
function heldBranches(lines: string[], chain: ChainBlock): HeldBranch[] {
  return chain.branches.map((branch, index) => {
    const next = index + 1 < chain.branches.length ? chain.branches[index + 1].line : chain.endLine;
    return { line: branch.line, marker: branch.marker, body: lines.slice(branch.line, next - 1) };
  });
}

const HELD_TEXT = 'holds text: empty it before removing it';
const MARKER_STYLE = /^(\s*)\{%(-?).*?(-?)%\}/;

// A marker that stays where it was keeps its indentation and trim flags; the line is only reworded.
function styled(marker: string, original: string | undefined): string {
  const style = original === undefined ? null : MARKER_STYLE.exec(original);
  return style === null ? marker : `${style[1]}${marker.replace('{% ', `{%${style[2]} `).replace(' %}', ` ${style[3]}%}`)}`;
}

function rewriteChain(source: Source, chain: ChainBlock, spec: ChainSpec): string[] | TemplateError {
  const held = heldBranches(source.lines, chain);
  const conditional = held.filter((branch) => branch.marker !== 'else');
  const otherwise = held.find((branch) => branch.marker === 'else');
  const dropped = [...conditional.slice(spec.branches.length), ...(spec.else || otherwise === undefined ? [] : [otherwise])];
  // dropping text the user wrote is data loss: they empty the branch first
  const holding = dropped.find((branch) => branch.body.some((text) => text.trim() !== ''));
  if (holding !== undefined) {
    return { line: holding.line, message: `the {% ${holding.marker} %} branch ${HELD_TEXT}` };
  }
  const written = chainMarkers(spec);
  const at = (index: number, original: number | undefined): string =>
    styled(written[index], original === undefined ? undefined : source.lines[original - 1]) + source.eol;
  const kept = spec.branches.flatMap((_, index) => [at(index, conditional[index]?.line), ...(index < conditional.length ? conditional[index].body : [])]);
  const elseLines = spec.else ? [at(spec.branches.length, otherwise?.line), ...(otherwise?.body ?? [])] : [];
  return [...kept, ...elseLines, at(written.length - 1, chain.endLine)];
}

/** The chain's markers rewritten for new conditions, added elsif branches and the else toggled; no branch's text is lost. */
export function replaceChain(text: string, line: number, chain: ChainSpec): EditResult {
  return edit(text, (source) => {
    const found = chainAt(source, line);
    if ('message' in found) return found;
    const problem = chainProblem(chain);
    if (problem !== undefined) return { line, message: problem };
    const rewritten = rewriteChain(source, found, chain);
    return Array.isArray(rewritten) ? splice(source.lines, found.line, found.endLine, rewritten) : rewritten;
  });
}

/** Whether an edit refused to drop a branch that holds text (#322): the popover says so in its own words, at the error's line. */
export const isHeldText = (error: TemplateError): boolean => error.message.endsWith(HELD_TEXT);

// Siblings trade slots; the lines between two siblings (a parent's own text after a chain) stay where they are, so a move down then up
// answers the input. joinLines moves the final line ending: a block leaving the end takes one, the new last one gives its own.
function reorder(lines: string[], siblings: MapBlock[], order: MapBlock[]): string[] {
  const span = (block: MapBlock): string[] => lines.slice(block.line - 1, block.endLine);
  const gap = (index: number): string[] =>
    index + 1 < siblings.length ? lines.slice(siblings[index].endLine, siblings[index + 1].line - 1) : [];
  const first = siblings[0].line;
  const last = siblings[siblings.length - 1].endLine;
  return [...lines.slice(0, first - 1), ...order.flatMap((block, index) => [...span(block), ...gap(index)]), ...lines.slice(last)];
}

/** The block starting at line moves to index among its siblings, under the same parent; its level never changes. */
export function moveBlock(text: string, line: number, index: number): EditResult {
  return edit(text, (source) => {
    const found = findBlock(source.map.blocks, line);
    if (found === undefined) return { line, message: `no heading or chain starts at line ${line}` };
    const { block, siblings } = found;
    if (!Number.isInteger(index) || index < 0 || index >= siblings.length) {
      return { line, message: `index ${index} is not a position among ${siblings.length} siblings` };
    }
    const others = siblings.filter((sibling) => sibling !== block);
    return reorder(source.lines, siblings, [...others.slice(0, index), block, ...others.slice(index)]);
  });
}

// The header rewritten through a fresh Document (never the parse's own), so comments, flow style and key order survive; the fences stay
// as written and the body is the text's own suffix. A text with no header gets one.
function writeHeader(source: Source, change: (doc: Document.Parsed) => void): string {
  const { header, body, bodyLine } = splitHeader(source.text);
  const doc = parseDocument(header);
  change(doc);
  // lineWidth 0: yaml would otherwise fold a long description or break a flow declaration at 80 columns
  const yamlLines = doc.toString({ lineWidth: 0 }).split('\n').slice(0, -1);
  const hasHeader = bodyLine > 1;
  const open = hasHeader ? source.lines[0].replace(ENDING, '') : FENCE;
  const close = hasHeader ? source.lines[bodyLine - 2].replace(ENDING, '') : FENCE;
  return [open, ...yamlLines, close, ''].join(source.eol) + body;
}

type Span = [start: number, end: number];
const pairOf = (map: YAMLMap, key: string): Pair<unknown, unknown> | undefined =>
  map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);

interface NameList { span: Span; names: Span[]; isFlow: boolean } // offsets in the text: from the key to the list's end, and each name

// Where the header's variables: list is, from yaml's own ranges; undefined with no list. The header's text starts after the opening fence's line
function nameList(source: Source): NameList | undefined {
  const { contents } = parseDocument(splitHeader(source.text).header);
  const pair = isMap(contents) ? pairOf(contents, 'variables') : undefined;
  const offset = source.lines[0]?.length ?? 0;
  const spanOf = (node: unknown): Span[] => (isNode(node) && node.range ? [[node.range[0] + offset, node.range[1] + offset]] : []);
  const [key] = spanOf(pair?.key);
  const [list] = spanOf(pair?.value);
  if (key === undefined || list === undefined || !isSeq(pair?.value)) return undefined;
  const names = pair.value.items.flatMap(spanOf);
  const isFlow = pair.value.flow === true;
  // a block list's own range ends on the line after it, so its last name says where it ends
  return { span: [key[0], isFlow ? list[1] : (names.at(-1)?.[1] ?? list[1])], names, isFlow };
}

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;
const replaced = (text: string, [start, end]: Span, by: string): string => text.slice(0, start) + by + text.slice(end);

// A list of its own at the header's end, in the form the shipped templates write; a text with no header gets one
function withNewList(source: Source, name: string): string[] {
  const list = ['variables:', `  - ${name}`].map((line) => line + source.eol);
  const { bodyLine } = source.parsed;
  return bodyLine === 1 ? [FENCE + source.eol, ...list, FENCE + source.eol, ...source.lines] : splice(source.lines, bodyLine - 1, bodyLine - 2, list);
}

/** The name at the end of the header's variables: list (#1262), as that list is written; every other byte stays. One already there changes
 * nothing, and a name the list cannot hold is refused by the parse of the new text. */
export function listVariable(text: string, name: string): EditResult {
  return edit(text, (source) => {
    if (source.parsed.variables.some((listed) => listed.name === name)) return source.text;
    const list = nameList(source);
    if (list === undefined) return withNewList(source, name);
    const last = list.names.at(-1);
    if (last === undefined) return replaced(source.text, [list.span[1] - 1, list.span[1] - 1], name); // inside the closing bracket
    if (list.isFlow) return replaced(source.text, [last[1], last[1]], `, ${name}`);
    const line = lineAt(source.text, last[0]);
    const dash = source.text.slice(source.text.lastIndexOf('\n', last[0]) + 1, last[0]); // the indentation and the dash, as the line above writes them
    return splice(source.lines, line + 1, line, [`${dash}${name}${source.eol}`]);
  });
}

/** The name out of the header's list (#1262), the key with the last one; the body's uses stay, since the render reads them without the list. */
export function unlistVariable(text: string, name: string): EditResult {
  return edit(text, (source) => {
    const index = source.parsed.variables.findIndex((listed) => listed.name === name);
    const list = index < 0 ? undefined : nameList(source);
    const at = list?.names[index];
    if (list === undefined || at === undefined) return source.text;
    if (list.names.length === 1) return splice(source.lines, lineAt(source.text, list.span[0]), lineAt(source.text, list.span[1]), []);
    if (!list.isFlow) return splice(source.lines, lineAt(source.text, at[0]), lineAt(source.text, at[0]), []);
    // the separator goes with the name: the one before it, or after it when it is the first
    return replaced(source.text, index === 0 ? [at[0], list.names[1][0]] : [list.names[index - 1][1], at[1]], '');
  });
}

/** #1132: a specialist's tier: in the header's yaml Document, every other line kept. undefined drops the key; a text with none comes back
 * as it was, so a file that never had a tier stays byte for byte. */
export function setTier(text: string, tier: Tier | undefined): EditResult {
  return edit(text, (source) => {
    if (tier !== undefined) return writeHeader(source, (doc) => doc.set('tier', tier));
    return hasTier(source.parsed.header) ? writeHeader(source, (doc) => doc.delete('tier')) : source.text;
  });
}

// The run of #s that opens an ATX heading, as the lint reads one; the rest of the line, its ending included, is kept as written
const HEADING_RUN = /^( {0,3})#{1,6}(?=[ \t\r\n]|$)/;
const MAX_HEADING_LEVEL = 6;

/** The heading on `line` set to `level` (#327, the heading fix): only its run of # changes. A header line or one that is no heading is refused. */
export function setHeadingLevel(text: string, line: number, level: number): EditResult {
  return edit(text, (source) => {
    const current = line >= source.parsed.bodyLine ? source.lines[line - 1] : undefined;
    const run = current === undefined ? null : HEADING_RUN.exec(current);
    if (current === undefined || run === null) return { line, message: `line ${line} is not a heading` };
    if (!Number.isInteger(level) || level < 1 || level > MAX_HEADING_LEVEL) return { line, message: `a heading level is 1 to ${MAX_HEADING_LEVEL}, not ${level}` };
    return splice(source.lines, line, line, [`${run[1]}${'#'.repeat(level)}${current.slice(run[0].length)}`]);
  });
}
