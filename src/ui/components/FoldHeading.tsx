import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';
import { t } from '@/i18n';

export type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
export type FoldHeadingProps = ComponentProps<'h1'> & ExtraProps & { tag: HeadingTag; onToggleFold(id: string): void }; // not onToggle: React's own

const TOGGLE = 'absolute -left-5.5 flex size-5 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring';
// The 20px button centred on the first line of its heading: h1 and h2 have 28px lines, the others 23 to 24px
const TOP: Record<HeadingTag, string> = { h1: 'top-1', h2: 'top-1', h3: 'top-0.5', h4: 'top-0.5', h5: 'top-0.5', h6: 'top-0.5' };

/** A preview's heading. One rehype-fold gave a state has its toggle in the pane's left padding, so no text moves; the toggle is the heading's
 * sibling, which keeps the heading's own accessible name. */
export function FoldHeading({ tag: Tag, onToggleFold, node, id, hidden, children, ...props }: FoldHeadingProps) {
  const state = node?.properties.dataFold;
  if (id === undefined || (state !== 'open' && state !== 'closed')) return <Tag {...props} id={id} hidden={hidden}>{children}</Tag>;
  const isOpen = state === 'open';
  const Icon = isOpen ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div data-fold-row="" hidden={hidden} className="relative">
      <button type="button" aria-expanded={isOpen} aria-labelledby={id} title={t(isOpen ? 'preview.fold' : 'preview.unfold')} className={`${TOGGLE} ${TOP[Tag]}`} onClick={() => onToggleFold(id)}>
        <Icon aria-hidden="true" className="size-4" />
      </button>
      <Tag {...props} id={id}>{children}</Tag>
    </div>
  );
}
