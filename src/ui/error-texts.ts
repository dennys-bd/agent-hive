// The error texts in both languages (#1321), split by language for size. i18n.ts spreads them, so its parity and glossary tests cover them.
export { type ErrorTextKey, errorTextsEn } from './error-texts-en.js';
export { errorTextsPt } from './error-texts-pt.js';

export type TextValues = Record<string, string | number>;

const PLACEHOLDER = /\{(\w+)\}/g;

/** `text` with its `{name}` placeholders filled; one with no value stays, since some texts carry a literal {id}. */
export const fill = (text: string, values: TextValues = {}): string =>
  text.replace(PLACEHOLDER, (match, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : match));
