// An error toast's copy button. createElement, not JSX: toast.ts is compiled by the root tsc too, which takes no .tsx. It imports nothing that
// imports toast.ts, and says a refusal on itself, since a toast about a toast could loop.
import { Check, Copy, X } from 'lucide-react';
import { createElement, type ReactElement, useEffect, useState } from 'react';
import { t } from '../i18n.js';

const MARK_MS = 2000;
const ICON = { idle: Copy, copied: Check, failed: X } as const;
const LABEL = { idle: 'detail.copy', copied: 'detail.copied', failed: 'toast.copyFailed' } as const;
const CLASS = 'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';
// sonner starts a swipe on a pointer that goes down on anything but a BUTTON, the icon included
const ICON_CLASS = 'pointer-events-none size-3.5';

/** Copies `text`. An element in sonner's cancel slot, so a click leaves the toast open, which a plain cancel would close. */
export function CopyErrorButton({ text }: { text: string }): ReactElement {
  const [mark, setMark] = useState<keyof typeof ICON>('idle');
  useEffect(() => {
    if (mark === 'idle') return undefined;
    const timer = setTimeout(() => setMark('idle'), MARK_MS);
    return () => clearTimeout(timer);
  }, [mark]);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setMark('copied');
    } catch {
      setMark('failed');
    }
  };
  const label = t(LABEL[mark]);
  return createElement(
    'button', { type: 'button', className: CLASS, 'aria-label': label, title: label, onClick: () => void copy() },
    createElement(ICON[mark], { className: ICON_CLASS, 'aria-hidden': true }),
  );
}
