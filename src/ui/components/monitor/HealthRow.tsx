import type { ReactNode } from 'react';

/** The body of máquina and of daemon (#984), under the title's text. */
export const HEALTH_BODY = 'flex flex-col gap-1.5 pt-0.5 pb-1.5 pl-[18px]';

interface HealthRowProps { label?: string; note: ReactNode; title?: string; noteTitle?: string; children?: ReactNode }

/** A figure of either section: its name, its value and what goes with it. In a narrow sidebar the note takes a line of its own, under the value:
 * beside it, neither would fit. */
export function HealthRow({ label = '', note, title, noteTitle, children }: HealthRowProps) {
  return (
    <div data-health-row="" title={title} className="grid grid-cols-[72px_minmax(0,1fr)_auto] gap-x-2 whitespace-nowrap leading-4 @max-[300px]:grid-cols-[72px_minmax(0,1fr)]">
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate">{children}</span>
      <span title={noteTitle} className="truncate text-muted-foreground @max-[300px]:col-start-2">{note}</span>
    </div>
  );
}
