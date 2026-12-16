import { END } from '../../types.js';
import type { Loops } from './flow-view.js';

// The flowchart's geometry (#134, #908): one row of nodes in the stages' order, top-aligned. Forward arrows between neighbours run straight on
// the node header's line; every other arrow (back edges, forward skips) runs above the row on a level, levels shared by arrows that do not
// overlap; an arrow between two segments of one strip is a side arc on its left (#914); loops arc on their node's top; the end circle follows the last node only where asked (Settings). Pure and DOM-free: no arrow reads a
// node's height, which sets only the layout's own height. ponytail: one row, hand-written; elkjs replaces it when parallel stages or several rows arrive.

export const GAP = 72; // between two nodes: an arrow and its pill
export const GAP_ARROW = 32; // between two nodes joined only by arrows with no pill (#480): room for the line and its head
export const GAP_BARE = 16; // between two nodes with the loops hidden (#480): no arrow, no pill
export const DEPTH = 28; // between two levels above the row (#908)
export const SPREAD = 20; // arrows sharing a node's top, apart
export const END_SIZE = 30;
export const TOP_LOOPS = 56; // the least room above the row when a loop exists: its arc and its pill (#887)
export const FORWARD_Y = 16; // a neighbour arrow, under the row's top: the node header's line (#908)
export const LOOP_RISE = 36;
export const MARGIN = 24;
export const NODE_MIN = 160; // the least a node is given, however little room the viewport leaves
export const PILL_SEPARATOR = ' · '; // #1188: between two triggers of one pill
// ponytail: the layout has no DOM, so a group's pill is estimated at text-xs; measure the text if a font or a script makes it wrong
export const PILL_CHAR = 7; // one character
export const PILL_PAD = 18; // the pill's padding and border, both sides
export const PILL_MARGIN = 24; // the line left in sight on each side of a group's pill between two neighbours
const CORNER = 8;

/** A segment's header line (#914): its top, in `count` equal segments of a box `height` tall, plus FORWARD_Y, from the box's top. */
export const segmentLine = (height: number, count: number, index: number): number => (index * height) / count + FORWARD_Y;

/** exit: the y offset from the node's top where its forward arrow leaves (#914); absent reads FORWARD_Y. */
export interface LayoutNode { id: string; width: number; height: number; exit?: number }
/** #914: the two segments of one strip an arrow joins, and how many segments the strip has. */
export interface Segments { from: number; to: number; count: number }
// unlabelled: carries no pill (#480); feedback: never inner by isInner (#576); inner: drawnEdgesOf's mark (#914), inner whatever isInner says;
// segments: an arrow between two segments of one strip (#914); pair: what groups arrows (#1188), the real stages' names when the ends are strips' ids
export interface LayoutEdge { id: string; from: string; to: string; automatic: boolean; unlabelled?: boolean; feedback?: boolean; inner?: boolean; segments?: Segments; pair?: string }
export interface LayoutOptions { end?: boolean; loops?: Loops; labels?: Readonly<Record<string, string>> } // end: the end circle, Settings only (#908); loops (#576): absent reads 'all'; 'none' draws no arrow (#909, #480); labels: each edge's pill text by id, read for a group's width alone (#1188)
export interface Box { id: string; x: number; y: number; width: number; height: number }
export const SIDE_STEP = 12; // #914: one nesting level of a strip's side arcs, into the gap before it
export const SIDE_SPARE = 8; // #914 review: what the deepest side arc leaves before the node ahead; two levels still fit GAP_ARROW
export type EdgeKind = 'forward' | 'above' | 'loop' | 'side';
/** An arrow as drawn. id: its first transition's; ids: every transition it stands for, in the edges' order (#1188). */
export interface Routed { id: string; ids: readonly string[]; kind: EdgeKind; path: string; label: { x: number; y: number }; dashed: boolean }
export interface Layout { nodes: Box[]; end?: Box; edges: Routed[]; width: number; height: number; levels: number; top: number }

type Path = Omit<Routed, 'ids'>;
interface Span extends LayoutEdge { i: number; j: number; ids: readonly string[]; pill: number } // pill: a group's estimated width, 0 for a single or with no pill (#1188)
interface Placed extends Span { a: Box; b: Box; exit: number }

const bottom = (b: Box): number => b.y + b.height;
const centre = (b: Box): number => b.x + b.width / 2;
/** #576 decision 1: neighbours in the row, forward or back, and never feedback. */
export const isInner = (i: number, j: number, feedback: boolean): boolean => !feedback && Math.abs(i - j) === 1;
/** #914: drawnEdgesOf's mark makes an arrow inside a strip inner, whatever its indices (both are the strip's) or its feedback. */
export const isInnerEdge = (e: Pick<LayoutEdge, 'inner' | 'feedback'>, i: number, j: number): boolean => e.inner === true || isInner(i, j, e.feedback === true);
const kindOf = (e: Span): EdgeKind => (e.segments !== undefined ? 'side' : e.i === e.j ? 'loop' : e.j === e.i + 1 ? 'forward' : 'above');
const range = (e: Span): [number, number] => [Math.min(e.i, e.j), Math.max(e.i, e.j)];

// The end circle sits after the row, centred on the neighbour arrows' line
const endBox = (x: number, top: number): Box => ({ id: END, x, y: top + FORWARD_Y - END_SIZE / 2, width: END_SIZE, height: END_SIZE });

// The room before each slot, the end circle's last (#480, #914): GAP_BARE with the loops hidden; GAP_ARROW when the arrows into the slot from
// the one before, and a strip's side arcs, which bulge into the room before it, all go without a pill; GAP when one carries a pill or none
// says, as in Settings. Before the first slot only its side arcs take room. A group's pill widens the gap it sits in, whichever way it goes (#1188)
function gapsOf(count: number, spans: readonly Span[], bare: boolean): number[] {
  return Array.from({ length: count + 1 }, (_, k) => {
    const sides = bare ? [] : spans.filter((e) => e.segments !== undefined && e.i === k);
    if (k === 0 && sides.length === 0) return 0;
    if (bare) return GAP_BARE;
    const into = [...spans.filter((e) => e.segments === undefined && e.i === k - 1 && e.j === k), ...sides];
    const gap = into.length > 0 && into.every((e) => e.unlabelled === true) ? GAP_ARROW : GAP;
    const pills = spans.filter((e) => e.segments === undefined && Math.min(e.i, e.j) === k - 1 && Math.max(e.i, e.j) === k && e.pill > 0);
    return Math.max(gap, ...pills.map((e) => e.pill + 2 * PILL_MARGIN));
  });
}

const sum = (values: readonly number[]): number => values.reduce((a, v) => a + v, 0);

// Each slot's x, the end circle's last: the widths before it and the gaps up to it (#914: every node its own width)
const xsOf = (widths: readonly number[], gaps: readonly number[]): number[] =>
  gaps.map((_, i) => MARGIN + sum(widths.slice(0, i)) + sum(gaps.slice(0, i + 1)));

// Each edge's node indices, the end circle's after the row. An edge naming an unknown node, or the end without its circle, is left out
function spansOf(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[], hasEnd: boolean): Span[] {
  const index = new Map([...nodes.map((n) => n.id), ...(hasEnd ? [END] : [])].map((id, i) => [id, i]));
  return edges.flatMap((e): Span[] => {
    const [i, j] = [index.get(e.from), index.get(e.to)];
    return i === undefined || j === undefined ? [] : [{ ...e, i, j, ids: [e.id], pill: 0 }];
  });
}

// What groups arrows (#1188): the edge's pair, else its ends, with the segments, since every side arc runs from its strip to itself
const pairKey = (e: LayoutEdge): string => e.pair ?? JSON.stringify([e.from, e.to, e.segments?.from, e.segments?.to]);

// One span per pair of stages (#1188), at its first edge's place: automatic, and with no pill, only when every transition is
function pairsOf(spans: readonly Span[], labels: LayoutOptions['labels']): Span[] {
  return [...new Set(spans.map(pairKey))].map((key) => {
    const members = spans.filter((e) => pairKey(e) === key);
    if (members.length === 1) return members[0];
    const ids = members.map((e) => e.id);
    const unlabelled = members.every((e) => e.unlabelled === true);
    const pill = unlabelled || labels === undefined ? 0 : ids.map((id) => labels[id] ?? '').join(PILL_SEPARATOR).length * PILL_CHAR + PILL_PAD;
    return { ...members[0], ids, automatic: members.every((e) => e.automatic), unlabelled, pill };
  });
}

// A group's pill above the row stays inside the chart (#1188); one wider than the chart is centred on it
function pillX(e: Span, { kind, label }: Path, width: number): number {
  if (e.pill === 0 || (kind !== 'above' && kind !== 'loop')) return label.x;
  return e.pill >= width ? width / 2 : Math.min(Math.max(label.x, e.pill / 2), width - e.pill / 2);
}

// Each arrow takes the lowest level whose arrows it does not overlap, the shortest span first, so an arrow over few nodes runs inside one over
// many. Spans are inclusive: two arrows touching one node never share a level, or one's vertical leg would cross the other's run (#908)
type RangeOf = (e: Span) => [number, number];
const segmentRange: RangeOf = (e) => (e.segments === undefined ? range(e) : [Math.min(e.segments.from, e.segments.to), Math.max(e.segments.from, e.segments.to)]);

function levelsOf(spans: readonly Span[], rangeOf: RangeOf = range): Map<string, number> {
  const width = (e: Span): number => rangeOf(e)[1] - rangeOf(e)[0];
  const sorted = [...spans].sort((p, q) => width(p) - width(q));
  const taken: { e: Span; level: number }[] = [];
  for (const e of sorted) {
    const [lo, hi] = rangeOf(e);
    const clashes = (level: number): boolean => taken.some((d) => d.level === level && rangeOf(d.e)[0] <= hi && lo <= rangeOf(d.e)[1]);
    let level = 1;
    while (clashes(level)) level += 1;
    taken.push({ e, level });
  }
  return new Map(taken.map(({ e, level }) => [e.id, level]));
}

// Each strip's side arcs nest by segment span among themselves alone: two strips never share a gap (#914)
const sideLevelsOf = (sides: readonly Span[]): Map<string, number> =>
  new Map([...new Set(sides.map((e) => e.i))].flatMap((i) => [...levelsOf(sides.filter((e) => e.i === i), segmentRange)]));

// A strip's deepest side arc must fit the gap before it, with SIDE_SPARE to spare, or it reaches the node before (#914 review)
const roomForSides = (gaps: readonly number[], spans: readonly Span[], depths: ReadonlyMap<string, number>): number[] =>
  gaps.map((gap, k) => Math.max(gap, ...spans.filter((e) => e.i === k && depths.has(e.id)).map((e) => (depths.get(e.id) ?? 0) * SIDE_STEP + SIDE_SPARE)));

// Where each arrow leaves or meets a node's top: SPREAD apart around its centre, in the edges' order
function offsetsOf(above: readonly Placed[]): Map<string, number> {
  const ends = above.flatMap((e) => [{ node: e.a.id, end: `${e.id}|from` }, { node: e.b.id, end: `${e.id}|to` }]);
  return new Map(ends.map(({ node, end }) => {
    const shared = ends.filter((o) => o.node === node);
    const at = shared.findIndex((o) => o.end === end);
    return [end, SPREAD * (at - (shared.length - 1) / 2)];
  }));
}

// Straight on the header's line; from a source whose exit sits lower (a merged strip's last segment, #914), out at the exit and up the gap's
// middle to the target's line, the pill on the rise
function forward(e: Placed, dashed: boolean, top: number): Path {
  const [x1, x2, y1, y2] = [e.a.x + e.a.width, e.b.x, top + e.exit, top + FORWARD_Y];
  if (y1 === y2) return { id: e.id, kind: 'forward', path: `M ${x1} ${y2} L ${x2} ${y2}`, label: { x: (x1 + x2) / 2, y: y2 }, dashed };
  const xm = (x1 + x2) / 2;
  const path = `M ${x1} ${y1} L ${xm - CORNER} ${y1} Q ${xm} ${y1} ${xm} ${y1 - CORNER} L ${xm} ${y2 + CORNER} Q ${xm} ${y2} ${xm + CORNER} ${y2} L ${x2} ${y2}`;
  return { id: e.id, kind: 'forward', path, label: { x: xm, y: (y1 + y2) / 2 }, dashed };
}

function loop(e: Placed, dashed: boolean, top: number): Path {
  const [x1, x2] = [e.a.x + e.a.width * 0.3, e.a.x + e.a.width * 0.7];
  const peak = top - LOOP_RISE;
  return { id: e.id, kind: 'loop', path: `M ${x1} ${top} C ${x1} ${peak}, ${x2} ${peak}, ${x2} ${top}`, label: { x: centre(e.a), y: top - LOOP_RISE * 0.75 }, dashed };
}

// Up from the source's top to its level, across, down to the target's top: the tip lands on the top (#908)
function over(e: Placed, xa: number, xb: number, level: number, dashed: boolean): Path {
  const sign = xb > xa ? 1 : -1;
  const path = `M ${xa} ${e.a.y} L ${xa} ${level + CORNER} Q ${xa} ${level} ${xa + sign * CORNER} ${level} L ${xb - sign * CORNER} ${level} Q ${xb} ${level} ${xb} ${level + CORNER} L ${xb} ${e.b.y}`;
  return { id: e.id, kind: 'above', path, label: { x: (xa + xb) / 2, y: level }, dashed };
}

// Between two segments of one strip (#914): an arc on its left from the source segment's line to the target's, bulging into the gap before it.
// The left side is free below the first segment's line, where the only arrow in lands; the right one carries the arrow out
function side(e: Placed, { from, to, count }: Segments, level: number, dashed: boolean): Path {
  const [x, d] = [e.a.x, SIDE_STEP * level];
  const [ys, yd] = [e.a.y + segmentLine(e.a.height, count, from), e.a.y + segmentLine(e.a.height, count, to)];
  return { id: e.id, kind: 'side', path: `M ${x} ${ys} C ${x - d} ${ys}, ${x - d} ${yd}, ${x} ${yd}`, label: { x: x - d * 0.75, y: (ys + yd) / 2 }, dashed };
}

function route(e: Placed, top: number, levels: ReadonlyMap<string, number>, offsets: ReadonlyMap<string, number>): Path {
  // #1188: a group is dashed whichever way it goes when all its transitions are automatic; a single only going back
  const isDashed = (isBack: boolean): boolean => e.automatic && (isBack || e.ids.length > 1);
  if (e.segments !== undefined) return side(e, e.segments, levels.get(e.id) ?? 1, isDashed(e.segments.to < e.segments.from));
  const dashed = isDashed(e.j < e.i);
  const kind = kindOf(e);
  if (kind === 'loop') return loop(e, dashed, top);
  if (kind === 'forward') return forward(e, dashed, top);
  const level = top - DEPTH * (levels.get(e.id) ?? 1);
  return over(e, centre(e.a) + (offsets.get(`${e.id}|from`) ?? 0), centre(e.b) + (offsets.get(`${e.id}|to`) ?? 0), level, dashed);
}

/** The chart (#134, #908): `nodes` in the stages' order, each as wide and as tall as given (a node's `exit` moves its forward arrow down, #914); `edges` between their ids or to END, which
 * only `{ end: true }` draws. An edge naming an unknown node is left out. Edges of one pair of stages are one arrow (#1188). Dashed: an automatic arrow that goes back, or a group of automatic ones. With `{ loops: 'none' }`
 * (#909, #480) no arrow is drawn, so the row starts at the margin and the nodes sit GAP_BARE apart, with no pill to make room for; with them
 * on, two nodes whose arrows all go `unlabelled` sit GAP_ARROW apart. With { loops: 'inner' } only the arrows isInnerEdge calls inner are drawn (#576). An edge with `segments` is a side arc on its strip's left (#914). */
export function layoutFlow(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[], options: LayoutOptions = {}): Layout {
  const hasEnd = options.end === true && edges.some((e) => e.to === END);
  const all = spansOf(nodes, edges, hasEnd);
  const loops = options.loops ?? 'all';
  const bare = loops === 'none';
  // #576 decision 2: só internas drops the outer spans before levels and offsets, so the room above the row shrinks with them; END sits after the
  // last node, which isInner alone would call a neighbour, and decision 1 calls an arrow to end outer
  const drawn = pairsOf(loops === 'inner' ? all.filter((e) => e.to !== END && isInnerEdge(e, e.i, e.j)) : all, options.labels);
  const spans = bare ? [] : drawn;
  const sideDepths = sideLevelsOf(spans.filter((e) => kindOf(e) === 'side'));
  const xs = xsOf(nodes.map((n) => n.width), roomForSides(gapsOf(nodes.length, drawn, bare), spans, sideDepths));
  const levels = levelsOf(spans.filter((e) => kindOf(e) === 'above'));
  const count = Math.max(0, ...levels.values());
  // The room above the row holds the levels, the outermost at MARGIN, and a loop's arc and pill (#887): with neither the row starts at the margin
  const top = Math.max(count * DEPTH + MARGIN, spans.some((e) => kindOf(e) === 'loop') ? TOP_LOOPS : MARGIN);
  const placed = nodes.map((n, i): Box => ({ id: n.id, x: xs[i], y: top, width: n.width, height: n.height }));
  const end = hasEnd ? endBox(xs[nodes.length], top) : undefined;
  const boxes = end === undefined ? placed : [...placed, end];
  const known = spans.map((e): Placed => ({ ...e, a: boxes[e.i], b: boxes[e.j], exit: nodes.at(e.i)?.exit ?? FORWARD_Y }));
  const offsets = offsetsOf(known.filter((e) => kindOf(e) === 'above'));
  const depths = new Map([...levels, ...sideDepths]);
  const right = boxes.at(-1);
  const width = (right === undefined ? MARGIN : right.x + right.width) + MARGIN;
  const routed = known.map((e): Routed => {
    const path = route(e, top, depths, offsets);
    return { ...path, ids: e.ids, label: { x: pillX(e, path, width), y: path.label.y } };
  });
  return {
    nodes: placed, ...(end === undefined ? {} : { end }), edges: routed, levels: count, top,
    width, height: Math.max(top, ...boxes.map(bottom)) + MARGIN,
  };
}

/** The tallest a node may grow (#134, #908): the viewport less the room above the row and the bottom margin, never under NODE_MIN. */
export const maxNodeHeight = (viewport: number, layout: Pick<Layout, 'top'>): number => Math.max(NODE_MIN, viewport - layout.top - MARGIN);

/** How many tasks of a scrolling list sit below its fold (#134): the node's rola para ver N. */
export function hiddenBelow(scrollHeight: number, clientHeight: number, scrollTop: number, count: number): number {
  if (count === 0 || scrollHeight <= clientHeight + 1) return 0;
  return Math.min(count, Math.ceil((scrollHeight - scrollTop - clientHeight) / (scrollHeight / count)));
}
