import type { LintAnnotation } from '../../../template-lint';
import { TierPicker } from '@/components/plugins/TierPicker';
import { VariableList } from '@/components/plugins/VariableList';
import { type Annotations, type EditorAnnotation, isAgent } from '@/hooks/use-annotations';
import type { ItemEditor } from '@/hooks/use-item-editor';
import { t } from '@/i18n';
import { isMarkdown } from '@/lib/template-view';

interface PaneProps { editor: ItemEditor; annotations: Annotations; workspaces: readonly string[] }
interface BodyProps extends PaneProps { path: string }

// #327: a row's lines are the editor's annotations on its variable, the pane's two checks only; a parse annotation never lands on a row,
// nor an agent's (#329), which names no variable
const ROW_CHECKS: readonly LintAnnotation['check'][] = ['required', 'unused', 'value']; // #621: a workspace value this template cannot take
const findingsOf = (list: readonly EditorAnnotation[], name: string): LintAnnotation[] =>
  list.filter((a): a is LintAnnotation => !isAgent(a) && ROW_CHECKS.includes(a.check) && a.variable === name);

// #1132: a specialist's tier sits above its variables, written through the item editor; a skill has none
function PaneBody({ editor, annotations, workspaces, path }: BodyProps) {
  return (
    <>
      {editor.item?.kind === 'specialist' && <TierPicker editor={editor} path={path} />}
      <VariableList
        text={editor.textOf(path)} values={annotations.values} workspaces={workspaces} viewAs={editor.viewAs}
        findings={(name) => findingsOf(annotations.list, name)} onFinding={annotations.openAt}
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
