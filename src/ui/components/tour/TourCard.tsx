import type { CSSProperties, ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface TourFootProps { label: string; skip?: string; next?: string; disabled?: boolean; onSkip(): void; onNext(): void }

/** A tour card's last line: where the tour is, and the buttons that end it or move it on. */
export function TourFoot({ label, skip, next, disabled = false, onSkip, onNext }: TourFootProps) {
  return (
    <div className="flex items-center gap-2.5 pt-0.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex-1" />
      {skip && <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={onSkip}>{skip}</Button>}
      {next && <Button type="button" size="xs" disabled={disabled} onClick={onNext}>{next}</Button>}
    </div>
  );
}

interface TourCardProps { label: string; style: CSSProperties; title: string; texts: readonly string[]; foot: ReactNode; children?: ReactNode }

/** One step of the tour (#657): it blocks nothing, so it is a dialog that is not modal. */
export function TourCard({ label, style, title, texts, foot, children }: TourCardProps) {
  return (
    <div role="dialog" aria-modal="false" aria-label={label} style={style} className="fixed z-50 flex w-[300px] flex-col gap-2 rounded-lg border border-ring bg-popover p-3.5 text-[13px] shadow-lg">
      <b className="font-semibold text-sm">{title}</b>
      {texts.map((text) => <p key={text} className="text-muted-foreground">{text}</p>)}
      {children}
      {foot}
    </div>
  );
}
