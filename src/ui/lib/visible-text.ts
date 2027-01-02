// Text from outside the Hive, shown where the user decides on it (#1411): a character that does not show, or that turns the order of the rest
// around, reads as its code point. Written out and never dropped, since what the user approves is what gets written. Pure.

// What Unicode calls ignorable (zero-width, bidi controls, tags, variation selectors, the Hangul fillers), the other control, format and
// separator characters, every space but the plain one, and the blank Braille pattern. A tab and a line break show as themselves
const HIDDEN = /(?![\t\n ])[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Z}\u2800]/u;
const EACH_HIDDEN = new RegExp(HIDDEN, 'gu');

export const hasHidden = (text: string): boolean => HIDDEN.test(text);
export const visibleText = (text: string): string =>
  text.replace(EACH_HIDDEN, (char) => `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
