import type { ReactNode } from 'react';

export function TextButton({ children, onClick }: { children: ReactNode; onClick(): void }) {
  return <button type="button" className="text-review hover:underline" onClick={onClick}>{children}</button>;
}

const CODE = /(`[^`]+`)/;
const CODE_OR_LINK = /(`[^`]+`|\[[^\]]+\])/;

/** A text of i18n with its `code` monospaced and, when the caller has somewhere to go, its [text] as a button (#1400). */
export function Rich({ text, onLink }: { text: string; onLink?(): void }) {
  return text.split(onLink === undefined ? CODE : CODE_OR_LINK).map((part, at) => {
    const key = `${at} ${part}`;
    if (part.length > 1 && part.startsWith('`')) return <span key={key} className="font-mono">{part.slice(1, -1)}</span>;
    if (onLink !== undefined && part.length > 1 && part.startsWith('[')) return <TextButton key={key} onClick={onLink}>{part.slice(1, -1)}</TextButton>;
    return <span key={key}>{part}</span>;
  });
}
