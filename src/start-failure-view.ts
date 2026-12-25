// What crosses to the start failure window's page (#1321), and what the page does with a text. Apart from start-failure.ts, which reads
// log.ts and with it node:fs: this file goes into the page's bundle.
import type { Reason } from './reason.js';

export type FailureCause =
  | { kind: 'timeout' }
  | { kind: 'silent' } // it exited and left no record
  | { kind: 'reason'; reason: Reason }
  | { kind: 'uncoded'; message: string };
export interface FailureView { cause: FailureCause; lines: string[]; isRetrying: boolean }
export interface TextPart { text: string; href?: string }

const LINK = /https?:\/\/[^\s<>"'`]+/g;
const TRAILING = /[.,;:!?)\]}]+$/; // the sentence's, not the link's
const SCHEME = /^https?:\/\//;

/** `text` in parts, its http(s) links apart, each labelled without its scheme. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(LINK)) {
    const href = match[0].replace(TRAILING, '');
    if (!URL.canParse(href)) continue;
    parts.push({ text: text.slice(end, match.index) }, { text: href.replace(SCHEME, ''), href });
    end = match.index + href.length;
  }
  return [...parts, { text: text.slice(end) }].filter((part) => part.text !== '');
}
