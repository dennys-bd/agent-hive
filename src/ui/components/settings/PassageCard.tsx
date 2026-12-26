import { PencilIcon } from 'lucide-react';
import { type KeyboardEvent, useContext, useMemo } from 'react';
import { renderPassages } from '../../../protocol-inserts';
import { BUILT_INS, parseTemplate, type RenderWorkspace, splitHeader, type TemplateError } from '../../../template';
import { namesRead } from '../../../template-variables';
import { Confirm } from '@/components/Confirm';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { newDraft, newKey, type Protocol, type ProtocolPassageView, type SaveError } from '@/hooks/use-protocol';
import { t } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { renderFor, WorkspaceValuesContext } from '@/lib/workspace-values';

export interface PassageCardProps { protocol: Protocol; after: string; saved?: ProtocolPassageView; workspaces: readonly string[] }
interface ActionsProps { protocol: Protocol; passageKey: string; isNew: boolean; isUnchanged: boolean; message: string; onSave(): void }

// The body is a suffix of the text (splitHeader), so swapping it keeps the header's bytes: `after:` cannot be broken from the card
const withBody = (text: string, body: string): string => `${text.slice(0, text.length - splitHeader(text).body.length)}${body}`;

// The render the runs use, once per workspace, with its values (#621). A workspace where it fails counts as not in
const shownIn = (text: string, targets: readonly RenderWorkspace[]): string[] =>
  targets.filter((target) => {
    const [rendered] = renderPassages([{ id: '', text }], target);
    return rendered.text !== undefined && rendered.text !== '';
  }).map((target) => target.name);

// In all, no label; in some, which; in none, say so
function conditionOf(names: readonly string[], all: number): string | undefined {
  if (names.length === all) return undefined;
  return names.length === 0 ? t('settings.protocol.inNone') : t('settings.protocol.onlyIn', { list: names.join(', ') });
}

// #1262: what a removal takes away is the saved text, where it is today
function deleteMessage(names: readonly string[], all: number): string {
  if (names.length === 0) return t('settings.protocol.deleteMessage.none');
  return names.length === all ? t('settings.protocol.deleteMessage') : t('settings.protocol.deleteMessage.some', { list: names.join(', ') });
}

// The user sees only the body: a file line inside it is counted from the body's first line; one in the header shows without a line
const errorText = ({ line, message }: TemplateError, bodyLine: number): string =>
  (line >= bodyLine ? t('settings.protocol.lineError', { line: line - bodyLine + 1, message }) : message);

function saveErrorLines(error: SaveError | undefined, bodyLine: number): string[] {
  if (error === undefined) return [];
  return typeof error === 'string' ? [t(error)] : error.map((e) => errorText(e, bodyLine));
}

// #336's errors: the saved passage is absent from that workspace's files, one red line per workspace with its first error
function leftOutLines(saved: ProtocolPassageView | undefined): string[] {
  if (saved === undefined) return [];
  const { bodyLine } = splitHeader(saved.text);
  return Object.entries(saved.errors).flatMap(([workspace, errors]) =>
    errors.slice(0, 1).map((error) => t('settings.protocol.leftOutOf', { workspace, error: errorText(error, bodyLine) })));
}

const isBuiltIn = (name: string): boolean => (BUILT_INS as readonly string[]).includes(name);

// #1262: a passage's header is not edited here, so its line names what the text reads, each leading to its form
function PassageVariables({ text }: { text: string }) {
  const openSettings = useContext(OpenSettingsContext);
  const names = useMemo(() => [...namesRead(parseTemplate(text)).keys()].filter((name) => !isBuiltIn(name)), [text]);
  if (names.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring a border and a legend; the group only names the variables
    <div role="group" aria-label={t('settings.section.variables')} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
      <span aria-hidden="true">{t('settings.section.variables')}</span>
      {names.map((name) => (
        <Button key={name} type="button" size="xs" variant="outline" aria-label={`${t('variables.edit')} ${name}`} className="font-mono" onClick={() => openSettings?.({ section: 'variables', variable: name })}>{name}</Button>
      ))}
    </div>
  );
}

function CardActions({ protocol, passageKey, isNew, isUnchanged, message, onSave }: ActionsProps) {
  return (
    <div className="flex items-center gap-1.5">
      <Button type="button" size="xs" disabled={isUnchanged} onClick={onSave}>{t('settings.protocol.save')}</Button>
      {isNew ? (
        <Button type="button" size="xs" variant="ghost" onClick={() => protocol.cancel(passageKey)}>{t('settings.protocol.cancel')}</Button>
      ) : (
        <Confirm
          title={t('settings.protocol.deleteTitle')} message={message} confirmLabel={t('settings.protocol.deleteConfirm')}
          onConfirm={() => protocol.remove(passageKey)} trigger={<Button type="button" size="xs" variant="ghost">{t('settings.protocol.delete')}</Button>}
        />
      )}
    </div>
  );
}

/** The user's passage (#337, handoff 11g): the blue left border of "customized", the body in a textarea that grows with it; the header is edited as
 * text on disk until the variables join the card (#1262). Saved only by "save" or ⌘S: each save rewrites every workspace's protocol files. */
export function PassageCard({ protocol, after, saved, workspaces }: PassageCardProps) {
  const passageKey = saved?.id ?? newKey(after);
  const savedText = saved?.text ?? newDraft(after);
  const text = protocol.drafts[passageKey] ?? savedText;
  const { body, bodyLine } = useMemo(() => splitHeader(text), [text]);
  const values = useContext(WorkspaceValuesContext);
  const targets = useMemo(() => workspaces.map((name) => renderFor(values, name)), [workspaces, values]);
  const condition = useMemo(() => conditionOf(shownIn(text, targets), targets.length), [text, targets]);
  const message = useMemo(() => deleteMessage(shownIn(savedText, targets), targets.length), [savedText, targets]);
  const isUnchanged = text === savedText;
  const save = (): void => {
    if (!isUnchanged) void protocol.save(passageKey);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (!(event.metaKey || event.ctrlKey) || event.key !== 's') return;
    event.preventDefault(); // ⌘S saves this passage, nothing else
    save();
  };
  const errors = [...saveErrorLines(protocol.saveErrors[passageKey], bodyLine), ...leftOutLines(saved)];
  return (
    <article
      aria-label={saved?.id ?? t('settings.protocol.newPassage')}
      className="flex flex-col gap-1.5 rounded-md border border-l-2 border-l-primary px-3 py-2 text-xs"
    >
      <div className="flex items-center gap-1.5">
        <PencilIcon aria-hidden className="size-3 text-muted-foreground" />
        <span className="flex-1 font-medium">{t('settings.protocol.yourPassage')}</span>
        {condition && <span className="text-muted-foreground">{condition}</span>}
      </div>
      <Textarea
        aria-label={t('settings.protocol.body')} value={body} onKeyDown={onKeyDown}
        onChange={(event) => protocol.edit(passageKey, withBody(text, event.currentTarget.value))} className="min-h-10 font-mono text-xs md:text-xs"
      />
      {[...new Set(errors)].map((line) => <p key={line} role="alert" className="text-destructive">{line}</p>)}
      {saved?.orphan && <p className="text-waiting">{t('settings.protocol.orphan')}</p>}
      <PassageVariables text={text} />
      <CardActions protocol={protocol} passageKey={passageKey} isNew={saved === undefined} isUnchanged={isUnchanged} message={message} onSave={save} />
    </article>
  );
}
