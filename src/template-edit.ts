// Text edits of a template (#311, node 1.2 of #309): insert, replace and remove a chain, move a block, add a variable, set a variable's
// value. Each edits whole lines (or the header's yaml Document) and answers the new text with its parse and map, so the editor reloads
// from one place. Node-free, like src/template.ts.
import { Document, isMap, isNode, isScalar, type Pair, parseDocument, type YAMLMap } from 'yaml';
import { type ChainSpec, chainMarkers, conditionProblem } from './template-condition.js';
import { buildMap, type MapBlock, type TemplateMap } from './template-map.js';
import { hasTier } from './template-tier.js';
import { type ParsedTemplate, parseTemplate, splitHeader, type TemplateError, type VariableValue } from './template.js';
import type { Tier } from './types.js';

export type EditResult = { ok: true; text: string; parsed: ParsedTemplate; map: TemplateMap } | { ok: false; error: TemplateError };

export interface VariableDeclaration {
  name: string;
  type?: 'boolean' | 'integer';
  min?: number; // integer only, as max (#1221)
  max?: number;
  values?: string[];
  default?: VariableValue;
  required?: boolean;
  workspaces?: Record<string, VariableValue>;
}

/** A declaration without its name: what updateVariable rewrites, the name staying (#321, decision 7). */
export type VariableFields = Omit<VariableDeclaration, 'name'>;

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
// Names that reach Object.prototype when the header is read back into a plain object.
const PROTOTYPE_NAMES = ['__proto__', 'constructor', 'prototype'];
const notDeclared = (name: string): TemplateError => ({ line: NO_LINE, variable: name, message: `variable "${name}" is not declared` });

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

/** name: { … } at the end of the header's variables:, validated by the parse of the new text. */
export function addVariable(text: string, declaration: VariableDeclaration): EditResult {
  return edit(text, (source) => {
    const { name, ...fields } = declaration;
    if (PROTOTYPE_NAMES.includes(name)) return { line: NO_LINE, variable: name, message: `"${name}" is not a name a variable can take` };
    const existing = source.parsed.variables.find((variable) => variable.name === name);
    if (existing !== undefined) return { line: existing.line, variable: name, message: `variable "${name}" is already declared` };
    // flow style, as the shipped templates write a declaration: one line per variable
    return writeHeader(source, (doc) => doc.setIn(['variables', name], doc.createNode(fields, { flow: true })));
  });
}

type Span = [start: number, end: number];
type FlowPair = Pair<unknown, unknown>;

const keyStart = (pair: FlowPair): number | undefined => (isNode(pair.key) ? pair.key.range?.[0] : undefined);
const valueEnd = (pair: FlowPair): number | undefined => (isNode(pair.value) ? pair.value.range?.[1] : undefined);
const pairOf = (map: YAMLMap, key: string): FlowPair | undefined =>
  map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);

// One `key: value` as yaml writes it inside a flow map, so a value with a comma or a colon is quoted for that context
function flowPairText(key: string, value: unknown): string {
  const doc = new Document({ [key]: value });
  if (isMap(doc.contents)) doc.contents.flow = true;
  return doc.toString({ lineWidth: 0 }).trim().slice('{ '.length, -' }'.length);
}

// The text a pair takes in its flow map, with the separator that goes with it: the one before it, or after it when it is the first
function pairSpan(map: YAMLMap, pair: FlowPair): Span | undefined {
  const at = map.items.indexOf(pair);
  const start = at > 0 ? valueEnd(map.items[at - 1]) : keyStart(pair);
  const end = at === 0 && map.items.length > 1 ? keyStart(map.items[1]) : valueEnd(pair);
  return start === undefined || end === undefined ? undefined : [start, end];
}

function appendSpan(map: YAMLMap, text: string): { span: Span; text: string } | undefined {
  const last = map.items.at(-1);
  if (last === undefined) return map.range ? { span: [map.range[0], map.range[1]], text: `{ ${text} }` } : undefined;
  const end = valueEnd(last);
  return end === undefined ? undefined : { span: [end, end], text: `, ${text}` };
}

// What setVariableValue changes in a flow declaration, as a span of the header and its new text: the one entry, or the workspaces: pair
// when it comes or goes. undefined when the declaration is not written that way, so the whole header is rewritten instead
function valueSplice(declaration: YAMLMap, workspace: string, value: VariableValue | undefined): { span: Span; text: string } | undefined {
  const entries = pairOf(declaration, 'workspaces');
  if (entries === undefined) return value === undefined ? undefined : appendSpan(declaration, flowPairText('workspaces', { [workspace]: value }));
  if (!isMap(entries.value) || !entries.value.flow) return undefined;
  const map = entries.value;
  const entry = pairOf(map, workspace);
  if (value !== undefined && entry === undefined) return appendSpan(map, flowPairText(workspace, value));
  if (entry === undefined) return undefined;
  if (value === undefined) {
    const span = map.items.length === 1 ? pairSpan(declaration, entries) : pairSpan(map, entry);
    return span && { span, text: '' };
  }
  const [start, end] = [keyStart(entry), valueEnd(entry)];
  return start === undefined || end === undefined ? undefined : { span: [start, end], text: flowPairText(workspace, value) };
}

// #621, decision 9: only the declaration's own bytes change, so every other header line stays as written (yaml would pad [a, b] to [ a, b ])
function spliceValue(source: Source, name: string, workspace: string, value: VariableValue | undefined): string | undefined {
  const declaration = parseDocument(splitHeader(source.text).header).getIn(['variables', name], true);
  if (!isMap(declaration) || !declaration.flow) return undefined;
  const splice = valueSplice(declaration, workspace, value);
  if (splice === undefined) return undefined;
  const offset = source.text.indexOf('\n') + 1; // the header's text starts after the opening fence's line
  const [start, end] = splice.span.map((at) => at + offset);
  return source.text.slice(0, start) + splice.text + source.text.slice(end);
}

/** workspaces.<workspace> of a declared variable; undefined removes it, so the workspace falls back to its value or the default. The last entry
 * gone takes the workspaces: key with it (#621): the declaration reads as shipped again, so a version whose only change was a value comes back
 * equal to its base. A flow declaration is edited in place; any other is rewritten with the header. */
export function setVariableValue(text: string, name: string, workspace: string, value: VariableValue | undefined): EditResult {
  return edit(text, (source) => {
    if (!source.parsed.variables.some((variable) => variable.name === name)) return notDeclared(name);
    const entries = ['variables', name, 'workspaces'];
    const path = [...entries, workspace];
    // nothing to remove is a success that leaves the text byte for byte as it was (deleteIn would throw on the missing parent)
    if (value === undefined && !parseDocument(splitHeader(source.text).header).hasIn(path)) return source.text;
    return spliceValue(source, name, workspace, value) ?? writeHeader(source, (doc) => {
      if (value !== undefined) return void doc.setIn(path, value);
      doc.deleteIn(path);
      const left = doc.getIn(entries);
      if (isMap(left) && left.items.length === 0) doc.deleteIn(entries);
    });
  });
}

/** A declared variable's fields rewritten in place, flow style (#321, decision 16); the name stays. An entry of workspaces: the fields do not
 * name is kept after the given ones, so a workspace that is no longer configured never loses its value (decision 11). */
export function updateVariable(text: string, name: string, fields: VariableFields): EditResult {
  return edit(text, (source) => {
    const existing = source.parsed.variables.find((variable) => variable.name === name);
    if (existing === undefined) return notDeclared(name);
    const { workspaces: given = {}, ...rest } = fields;
    // a workspace that is no longer configured never loses its entry (decision 11)
    const kept = Object.entries(existing.workspaces).filter(([workspace]) => !Object.hasOwn(given, workspace));
    const workspaces = { ...given, ...Object.fromEntries(kept) };
    const declaration = Object.keys(workspaces).length === 0 ? rest : { ...rest, workspaces };
    // setIn on an existing key replaces its value where it stands: the declaration keeps its line and the comment above it
    return writeHeader(source, (doc) => doc.setIn(['variables', name], doc.createNode(declaration, { flow: true })));
  });
}

/** A declared variable's declaration goes (#321), and a variables: left empty goes with it. The body's uses stay: the pane's dialog named
 * them first (decision 9). */
export function removeVariable(text: string, name: string): EditResult {
  return edit(text, (source) => {
    if (!source.parsed.variables.some((variable) => variable.name === name)) return notDeclared(name);
    return writeHeader(source, (doc) => {
      doc.deleteIn(['variables', name]);
      const variables = doc.get('variables');
      if (isMap(variables) && variables.items.length === 0) doc.delete('variables');
    });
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
