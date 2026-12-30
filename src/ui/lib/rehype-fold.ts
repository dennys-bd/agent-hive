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
