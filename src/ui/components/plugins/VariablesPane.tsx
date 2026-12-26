import { useContext, useEffect, useRef, useState } from 'react';
import { listVariable, unlistVariable } from '../../../template-edit';
import type { LintAnnotation } from '../../../template-lint';
import { TierPicker } from '@/components/plugins/TierPicker';
import { VariableList } from '@/components/plugins/VariableList';
import { type Annotations, type EditorAnnotation, isAgent } from '@/hooks/use-annotations';
import type { ItemEditor } from '@/hooks/use-item-editor';
import { type MessageKey, t } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { isMarkdown } from '@/lib/template-view';

interface PaneProps { editor: ItemEditor; annotations: Annotations; workspaces: readonly string[] }
interface BodyProps extends PaneProps { path: string }

// #327, #1262: a card's lines are the editor's annotations on its variable, one per check: a name with no definition has one on every line that
// reads it. A parse annotation never lands on a card, nor an agent's (#329), which names no variable
const ROW_CHECKS: readonly LintAnnotation['check'][] = ['undeclared', 'required', 'unused', 'value'];
const findingsOf = (list: readonly EditorAnnotation[], name: string): LintAnnotation[] =>
  list.filter((a): a is LintAnnotation => !isAgent(a) && ROW_CHECKS.includes(a.check) && a.variable === name)
    .filter((a, index, all) => all.findIndex((other) => other.check === a.check) === index);

// #1132: a specialist's tier sits above its variables, written through the item editor; a skill has none. #1262: the column's two edits go the
// same way, so a clean text saves at once and a dirty one waits for ⌘S
function PaneBody({ editor, annotations, workspaces, path }: BodyProps) {
  const openSettings = useContext(OpenSettingsContext);
  const [error, setError] = useState<MessageKey>();
  const list = (name: string): void => setError(editor.applyEdit(listVariable(editor.textOf(path), name)));
  // Settings calls it after its own save, when this render is long past: the ref holds the last one's
  const latest = useRef(list);
  useEffect(() => { latest.current = list; });
  const template = editor.item?.name ?? '';
  const open = (name: string): void =>
    openSettings?.({ section: 'variables', variable: name, from: { template, ...(name === '' ? { list: (created: string) => latest.current(created) } : {}) } });
  return (
    <>
      {editor.item?.kind === 'specialist' && <TierPicker editor={editor} path={path} />}
      {error && <p role="alert" className="px-3 pt-3 text-destructive text-xs">{t(error)}</p>}
      <VariableList
        text={editor.textOf(path)} values={annotations.values} workspaces={workspaces} viewAs={editor.viewAs}
        findings={(name) => findingsOf(annotations.list, name)} onFinding={annotations.openAt}
        isOff={editor.isReadOnly || editor.viewAs !== undefined || editor.isLocked}
        onList={list} onUnlist={(name) => setError(editor.applyEdit(unlistVariable(editor.textOf(path), name)))} onOpen={open}
      />
    </>
  );
}

/** The right pane's variables under "view as" (#321, #1262): the names the open markdown file's header lists. Keyed by item and file, so a
 * switch starts with no error left. */
export function VariablesPane({ editor, annotations, workspaces }: PaneProps) {
  const { item, path } = editor;
  if (item === undefined || editor.read === undefined || path === undefined) return null;
  if (!isMarkdown(path)) return <p className="p-3 text-muted-foreground text-xs">{t('plugins.variables.none')}</p>;
  return <PaneBody key={`${item.id}\0${path}`} editor={editor} annotations={annotations} workspaces={workspaces} path={path} />;
}
