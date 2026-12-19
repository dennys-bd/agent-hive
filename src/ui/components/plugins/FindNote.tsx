import { ariaKeyShortcut, displayBinding } from '../../../shortcuts.js';
import { Button } from '@/components/ui/button';
import { type MessageKey, t } from '@/i18n';
import type { HiddenMatches } from '@/lib/hidden-matches';
import { binding, isMac } from '@/lib/shortcut-bindings';

/** A line between the tabs and the text. */
export const NOTE = 'border-b px-3 py-1 text-xs';

interface FindNoteProps {
  matches?: HiddenMatches; // undefined: nothing to say
  isPreview: boolean; // "view as" rendered: the reason in place of the action
  isReadOnly: boolean; // a read-only text has no replace field, whatever the find's state says
  onShowText?(): void; // absent: no text mode to switch to
}

const counted = (key: 'some' | 'all' | 'current' | 'replace', n: number): string => t(`plugins.find.${key}.${n === 1 ? 'one' : 'other'}` satisfies MessageKey, { n });

// The base, the current match's part, then at most one ending
function sentenceOf({ count, isAll, isCurrent, isReplaceOpen }: HiddenMatches, { isPreview, isReadOnly }: FindNoteProps): string {
  const current = isCurrent && !isAll ? counted('current', count) : '';
  const replace = isReplaceOpen && !isReadOnly ? counted('replace', count) : '';
  return `${counted(isAll ? 'all' : 'some', count)}${current}${isPreview ? t('plugins.find.preview') : replace}`;
}

/** The find's matches in hidden lines (#1233), right above the text. The status stays mounted, empty with nothing to say, so a screen reader
 * hears each new sentence; the invisible copy holds the longest one's height, so stepping never moves the find widget under the pointer. */
export function FindNote(props: FindNoteProps) {
  const { matches, onShowText } = props;
  const keys = binding('toggleEditorMode');
  return (
    <div className={matches && `${NOTE} flex items-baseline gap-3 ${matches.isCurrent ? 'text-foreground' : 'text-muted-foreground'}`}>
      <span className="grid min-w-0 flex-1">
        <span role="status" className="col-start-1 row-start-1">{matches && sentenceOf(matches, props)}</span>
        {matches && <span aria-hidden="true" className="invisible col-start-1 row-start-1">{sentenceOf({ ...matches, isCurrent: true }, props)}</span>}
      </span>
      {matches && onShowText && (
        <Button type="button" variant="link" className="h-auto shrink-0 gap-1.5 p-0 text-xs" aria-keyshortcuts={keys === null ? undefined : ariaKeyShortcut(keys, isMac())} onClick={onShowText}>
          {t('plugins.find.showText')}
          {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: the kbd sits inside the button but is not itself focusable; the button announces the key through aria-keyshortcuts */}
          {keys !== null && <kbd aria-hidden="true" className="font-normal font-sans text-muted-foreground tracking-widest">{displayBinding(keys, isMac())}</kbd>}
        </Button>
      )}
    </div>
  );
}
