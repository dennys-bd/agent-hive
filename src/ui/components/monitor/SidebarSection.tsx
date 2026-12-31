import { type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { SectionTitle } from '@/components/tasks/TasksSection';
import { t } from '@/i18n';
import { EDGE_STEP, type MeasuredSection, maxHeight, resized } from '@/lib/monitor-sidebar';
import { type MonitorSection, updateMonitorView, useMonitorView, withSection } from '@/lib/monitor-view';
import { clampHeight, SECTION_MIN } from '@/lib/tasks-sidebar';

/** aside: what the title says on its right, shown closed too. */
export interface SectionEntry { id: MonitorSection; title: string; aside?: ReactNode; body: ReactNode }

interface Drag { id: MonitorSection; y: number; from: readonly MeasuredSection[]; next?: readonly MeasuredSection[] }
interface EdgeHandlers { onPointerDown(event: PointerEvent): void; onPointerMove(event: PointerEvent): void; onLostPointerCapture(): void; onKeyDown(event: KeyboardEvent): void }

const STEPS: Partial<Record<string, number>> = { ArrowUp: -EDGE_STEP, ArrowDown: EDGE_STEP };
const heightOf = (sections: readonly MeasuredSection[], id: MonitorSection): number | undefined => sections.find((section) => section.id === id)?.height;

// One write for the whole gesture: the resized section and the ones it froze
const store = (heights: readonly MeasuredSection[]): void =>
  updateMonitorView((view) => heights.reduce((next, { id, height }) => withSection(next, id, { height }), view));

/** The open sections as they are drawn, now and as they change: an edge's values are only known from the layout. */
function useDrawn(frame: RefObject<HTMLDivElement | null>, open: readonly MonitorSection[]): { drawn: readonly MeasuredSection[]; measure(): MeasuredSection[] } {
  const [drawn, setDrawn] = useState<readonly MeasuredSection[]>([]);
  const elementOf = (id: MonitorSection): HTMLElement | null => frame.current?.querySelector<HTMLElement>(`[data-section="${id}"]`) ?? null;
  const measure = (): MeasuredSection[] => open.map((id) => ({ id, height: elementOf(id)?.offsetHeight ?? 0 }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: the open sections are what is observed; measure and elementOf only read them
  useEffect(() => {
    const read = (): void => setDrawn(measure());
    read();
    const observer = new ResizeObserver(read);
    for (const element of open.map(elementOf)) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [open.join(' ')]);
  return { drawn, measure };
}

/** An edge's drag and its arrow keys (#969). A drag starts from the heights drawn at the press, draws from a draft and is written once, when the
 * capture ends, a cancelled one too. An unmount or a toggle mid-drag writes nothing. */
function useResize(measure: () => MeasuredSection[]): { draft?: readonly MeasuredSection[]; cancel(): void; edgeOf(id: MonitorSection): EdgeHandlers } {
  const drag = useRef<Drag>(undefined);
  const [draft, setDraft] = useState<readonly MeasuredSection[]>();
  const cancel = (): void => {
    drag.current = undefined;
    setDraft(undefined);
  };
  const edgeOf = (id: MonitorSection): EdgeHandlers => ({
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      event.preventDefault(); // no text selection while dragging
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id, y: event.clientY, from: measure() };
    },
    onPointerMove: (event) => {
      const held = drag.current;
      if (held?.id !== id) return;
      const moved = event.clientY - held.y;
      if (moved === 0 && held.next === undefined) return; // a press alone: a browser may send a move with it
      const next = resized(held.from, id, (heightOf(held.from, id) ?? 0) + moved);
      drag.current = { ...held, next };
      setDraft(next);
    },
    onLostPointerCapture: () => {
      const next = drag.current?.next;
      cancel();
      if (next) store(next);
    },
    onKeyDown: (event) => {
      const step = STEPS[event.key];
      if (step === undefined) return;
      event.preventDefault(); // the arrows would scroll the section
      const from = measure();
      store(resized(from, id, (heightOf(from, id) ?? 0) + step));
    },
  });
  return { draft, cancel, edgeOf };
}

// The 7px between two open sections, its line in sight on hover and with the keyboard's focus
function SectionEdge({ title, height, max, ...handlers }: EdgeHandlers & { title: string; height?: number; max: number }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator is the WAI-ARIA splitter pattern, as the console's handle
    <div
      role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={t('tasks.sidebar.resize', { name: title })} title={t('monitor.sidebar.resizeHint')}
      aria-valuemin={SECTION_MIN} aria-valuemax={max} aria-valuenow={height ?? SECTION_MIN} {...handlers}
      className="group mt-auto flex h-[7px] flex-none cursor-row-resize touch-none select-none items-center outline-none"
    >
      <span className="h-px w-full group-hover:bg-empty group-focus-visible:bg-empty" />
    </div>
  );
}

// max-h is SECTION_MAX: a taller content would jump to it as soon as a drag froze the section
const SIZE = { closed: 'flex-none', last: 'min-h-[200px] flex-[1_1_0]', open: 'max-h-[560px] min-h-[60px] flex-[0_1_auto]' };

interface SectionProps { entry: SectionEntry; isOpen: boolean; isLast: boolean; height?: number; onToggle(): void; edge?: ReactNode }

// A closed body stays mounted, as the tasks sidebar's. scroll-pt keeps a row the keyboard reaches from landing under a body's sticky head
function Section({ entry, isOpen, isLast, height, onToggle, edge }: SectionProps) {
  const size = isOpen ? (isLast ? 'last' : 'open') : 'closed';
  return (
    <div data-section={entry.id} className={`flex flex-col ${SIZE[size]}`} style={size === 'open' && height !== undefined ? { height: clampHeight(height) } : undefined}>
      <SectionTitle title={entry.title} action={entry.aside} isOpen={isOpen} onToggle={onToggle} />
      <div hidden={!isOpen} className={`scrollbar-none min-h-0 scroll-pt-5 overflow-y-auto overflow-x-hidden ${isLast ? 'flex-1' : 'flex-[0_1_auto]'}`}>{entry.body}</div>
      {edge}
    </div>
  );
}

/** The monitor's left sidebar as sections (#969): the tasks sidebar's look with its own sizes. A section is as tall as its content until an edge
 * is dragged; the last open one of those drawn takes what is left. */
export function SidebarSections({ sections }: { sections: readonly SectionEntry[] }) {
  const stored = useMonitorView().sections;
  const frame = useRef<HTMLDivElement>(null);
  const open = sections.map((entry) => entry.id).filter((id) => stored[id].isOpen);
  const last = open.at(-1);
  const { drawn, measure } = useDrawn(frame, open);
  const { draft, cancel, edgeOf } = useResize(measure);
  const toggle = (id: MonitorSection): void => {
    cancel(); // the heights a drag started from are gone
    updateMonitorView((view) => withSection(view, id, { isOpen: !view.sections[id].isOpen }));
  };
  return (
    <div ref={frame} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {sections.map((entry) => {
        const { id, title } = entry;
        const { isOpen, height } = stored[id];
        const hasEdge = isOpen && id !== last;
        return (
          <Section
            key={id} entry={entry} isOpen={isOpen} isLast={id === last} height={heightOf(draft ?? [], id) ?? height} onToggle={() => toggle(id)}
            edge={hasEdge && <SectionEdge title={title} height={heightOf(drawn, id)} max={maxHeight(drawn, id)} {...edgeOf(id)} />}
          />
        );
      })}
    </div>
  );
}
