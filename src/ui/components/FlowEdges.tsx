import { Fragment, useId } from 'react';
import { t } from '@/i18n';
import { END_SIZE, type Layout, PILL_SEPARATOR, type Routed } from '@/lib/flow-layout';

interface FlowEdgesProps { layout: Layout; labels: Record<string, string>; pills?: ReadonlySet<string>; selected?: string; onSelect?(id: string): void }

/** A fixed 6px head in user space (#269): with the default strokeWidth units it grew with the line and changed size on selection. refX at the
 * tip, since every path ends on its target's edge. */
export function ArrowHead({ id, fill }: { id: string; fill: string }) {
  return <marker id={id} viewBox="0 0 8 8" refX="8" refY="4" markerUnits="userSpaceOnUse" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z" fill={fill} /></marker>;
}

export const PILL = 'absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[9px] border bg-background px-2 text-muted-foreground text-xs leading-[18px]';

const holds = (edge: Routed, selected: string | undefined): boolean => selected !== undefined && edge.ids.includes(selected);

interface EdgePillProps extends Pick<FlowEdgesProps, 'labels' | 'selected' | 'onSelect'> { edge: Routed }

/** An arrow's pill: its triggers, one after the other (#1188). With onSelect a single's pill is the button, and a group's holds one button per
 * trigger, since buttons do not nest: the pill is lit with the arrow, only the selected trigger is pressed. */
function EdgePill({ edge, labels, selected, onSelect }: EdgePillProps) {
  const style = { left: edge.label.x, top: edge.label.y };
  const isLit = holds(edge, selected);
  if (onSelect === undefined) return <span className={PILL} style={style}>{edge.ids.map((id) => labels[id] ?? '').join(PILL_SEPARATOR)}</span>;
  if (edge.ids.length === 1) {
    return (
      <button type="button" aria-pressed={isLit} className={`${PILL} hover:text-foreground ${isLit ? 'border-foreground text-foreground' : ''}`} style={style} onClick={() => onSelect(edge.id)}>
        {labels[edge.id] ?? ''}
      </button>
    );
  }
  return (
    <span className={`${PILL} ${isLit ? 'border-foreground' : ''}`} style={style}>
      {edge.ids.map((id, k) => (
        <Fragment key={id}>
          {k > 0 && PILL_SEPARATOR}
          <button type="button" aria-pressed={id === selected} className={`rounded-sm hover:text-foreground ${id === selected ? 'text-foreground' : ''}`} onClick={() => onSelect(id)}>{labels[id] ?? ''}</button>
        </Fragment>
      ))}
    </span>
  );
}

/** The flowchart's arrows (#134): one SVG under the nodes, each arrow 1.5px in border with a triangular head, dashed (4 4) as the layout says
 * (#1188); each pill on its arrow in background, so it covers the line behind it; the end circle when the layout has one. `pills` (the flow
 * view, #908) names the transitions that ask for one; without it every arrow has its pill. With onSelect (Settings) a pill selects its
 * transition and the selected one's arrow is drawn in foreground. */
export function FlowEdges({ layout, labels, pills, selected, onSelect }: FlowEdgesProps) {
  const marker = `flow-arrow-${useId().replace(/[^A-Za-z0-9-]/g, '')}`; // useId's colons are no valid url(#…) fragment
  return (
    <>
      <svg aria-hidden="true" className="pointer-events-none absolute top-0 left-0" width={layout.width} height={layout.height}>
        <defs>
          <ArrowHead id={marker} fill="var(--border)" />
          <ArrowHead id={`${marker}-selected`} fill="var(--foreground)" />
        </defs>
        {layout.edges.map((e) => {
          const isLit = holds(e, selected);
          return (
            <path
              key={e.id} data-edge={e.id} data-kind={e.kind} d={e.path} fill="none" markerEnd={`url(#${isLit ? `${marker}-selected` : marker})`}
              stroke={isLit ? 'var(--foreground)' : 'var(--border)'} strokeWidth={isLit ? 1.75 : 1.5} strokeDasharray={e.dashed ? '4 4' : undefined}
            />
          );
        })}
      </svg>
      {layout.edges.map((e) => (pills === undefined || e.ids.some((id) => pills.has(id))
        ? <EdgePill key={e.id} edge={e} labels={labels} selected={selected} onSelect={onSelect} />
        : null))}
      {layout.end && (
        <span className="absolute flex items-center justify-center rounded-full border bg-background text-muted-foreground text-xs" style={{ left: layout.end.x, top: layout.end.y, width: END_SIZE, height: END_SIZE }}>
          {t('flow.end')}
        </span>
      )}
    </>
  );
}
