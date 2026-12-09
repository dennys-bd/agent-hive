import { useId, useMemo, useState } from 'react';
import { agentName } from '../../../agents';
import { deliveredName, parseTemplate } from '../../../template';
import { setTier } from '../../../template-edit';
import { isTier, type TierChoice, tierChoice } from '../../../template-tier';
import { TIERS } from '../../../types';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { ItemEditor } from '@/hooks/use-item-editor';
import { type MessageKey, t } from '@/i18n';

// The handoff's segmented control: the checked value on the accent, a disabled one keeps it legible in muted text; colour means nothing here
const ITEM = 'flex-1 px-2 font-normal text-muted-foreground hover:bg-transparent hover:text-foreground disabled:text-faint disabled:opacity-100 data-[state=on]:bg-accent data-[state=on]:text-foreground disabled:data-[state=on]:text-muted-foreground';
const HINT = 'text-muted-foreground';

// The open file's choice; the original's tier comes from the Hive's original of the same file, which the editor reads while a version is
// open and keeps cached after a switch to the original itself, where there is nothing to show beside it
function useChoice(editor: ItemEditor, path: string): { text: string; choice: TierChoice } {
  const text = editor.textOf(path);
  const parsed = useMemo(() => parseTemplate(text), [text]);
  const shipped = editor.read?.version === null ? undefined : editor.original?.files.find((f) => deliveredName(f.path) === deliveredName(path))?.text;
  const original = useMemo(() => (shipped === undefined ? undefined : parseTemplate(shipped)), [shipped]);
  return { text, choice: tierChoice(parsed, original) };
}

// t() answers a string: the model is spliced in as its own element, so it renders in mono (PrDescription's OpenedLine does the same).
// Only Claude reads a subagent's model:, and copy names an agent from AGENTS (#925)
function HandModel({ model }: { model: string }) {
  const [before, after] = t('plugins.tier.handModel', { agent: agentName('claude') }).split('{model}');
  return <p className={HINT}>{before}<code className="font-mono text-soft">{model}</code>{after}</p>;
}

function Hints({ choice, isOriginalLocked }: { choice: TierChoice; isOriginalLocked: boolean }) {
  const { value, handModel } = choice;
  // handModel is set only with no tier: key, so the value is default whenever it shows; Claude runs on that model, not the session's
  return (
    <>
      {handModel !== undefined
        ? <HandModel model={handModel} />
        : <p className={HINT}>{value === 'default' ? t('plugins.tier.default') : t('plugins.tier.mapped', { tier: value })}</p>}
      {isOriginalLocked && <p className={HINT}>{t('plugins.tier.readOnly')}</p>}
      <p className={HINT}>{t('plugins.tier.stageNote')}</p>
    </>
  );
}

/** A specialist's model tier (#1132, handoff of the `agent` screen): cheap, default or strong, written into the open version's header
 * through the item editor's write, so a clean buffer saves at once and a dirty one waits for ⌘S. Disabled exactly when the text is not
 * writable: the read-only original, a "view as" preview, the assist at work. */
export function TierPicker({ editor, path }: { editor: ItemEditor; path: string }) {
  const titleId = useId();
  const { text, choice } = useChoice(editor, path);
  const [error, setError] = useState<MessageKey>();
  const isDisabled = editor.isReadOnly || editor.viewAs !== undefined || editor.isLocked;
  // A single toggle group answers '' when the checked value is clicked again: nothing to write. default drops the key, except under an
  // original that declares a tier, which a version without the key would read as
  const pick = (next: string): void => {
    if (!isTier(next)) return;
    setError(editor.applyEdit(setTier(text, next === 'default' && choice.original === undefined ? undefined : next)));
  };
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-1.5 border-b px-3 py-2 text-xs">
      <div className="flex justify-between text-muted-foreground">
        <span id={titleId}>{t('plugins.tier.title')}</span>
        {choice.original !== undefined && <span>{t('plugins.tier.original', { tier: choice.original })}</span>}
      </div>
      <ToggleGroup
        type="single" size="xs" role="radiogroup" aria-labelledby={titleId} value={choice.value} onValueChange={pick} disabled={isDisabled}
        className="w-full rounded-md border bg-background p-0.5"
      >
        {TIERS.map((value) => (
          <ToggleGroupItem key={value} value={value} title={value === 'default' ? t('plugins.tier.default') : undefined} className={ITEM}>{value}</ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Hints choice={choice} isOriginalLocked={editor.isReadOnly} />
      {error && <p role="alert" className="text-destructive">{t(error)}</p>}
    </section>
  );
}
