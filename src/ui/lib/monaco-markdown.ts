// Markdown's folding by heading in the editor. Monaco's markdown language folds only by indentation and region markers, and it drops both
// once a registered provider answers, so the provider merges them back in.
import type * as Monaco from 'monaco-editor';
import type { editor } from 'monaco-editor';
import { computeRanges } from 'monaco-editor/esm/vs/editor/contrib/folding/browser/indentRangeProvider.js';
import { t } from '@/i18n';
import { onShortcutKey } from '@/lib/dock-layout';
import { headingFolds, type LineFold, mergeFolds } from '@/lib/markdown-folds';
import type { OperationId } from '../../types';

type Api = Pick<typeof Monaco.languages, 'registerFoldingRangeProvider'>;

const MARKDOWN = 'markdown'; // Monaco's language id
// The markers of Monaco's own markdown language (basic-languages/markdown), written again to keep this module free of its chunk
const REGION = { start: /^\s*<!--\s*#?region\b.*-->/, end: /^\s*<!--\s*#?endregion\b.*-->/ };
const FOLD_ALL = [{ id: 'foldAll', action: 'editor.foldAll' }, { id: 'unfoldAll', action: 'editor.unfoldAll' }] as const;

function monacoFolds(model: editor.ITextModel): LineFold[] {
  const regions = computeRanges(model, false, REGION);
  return Array.from({ length: regions.length }, (_, i) => ({ start: regions.getStartLineNumber(i), end: regions.getEndLineNumber(i) }));
}

/** Folds every markdown model by heading. Once per page. */
export function registerMarkdownFolding(languages: Api): void {
  languages.registerFoldingRangeProvider(MARKDOWN, {
    provideFoldingRanges: (model) => mergeFolds(headingFolds(model.getLinesContent()), monacoFolds(model)),
  });
}

/** An editor's fold all and unfold all over markdown: in its context menu, and on the Hive's keys with the focus in `host`; its fold controls
 * always shown. Returns the undo of the keys; the rest ends with the editor. */
export function attachMarkdownFolding(view: editor.IStandaloneCodeEditor, host: HTMLElement): () => void {
  const isMarkdown = (): boolean => view.getModel()?.getLanguageId() === MARKDOWN;
  const run = (action: string): void => { void view.getAction(action)?.run(); };
  if (isMarkdown()) view.updateOptions({ showFoldingControls: 'always' });
  FOLD_ALL.forEach(({ id, action }, i) => {
    view.addAction({
      id: `hive.${id}`, label: t(`shortcuts.${id}`), precondition: `editorLangId == ${MARKDOWN}`,
      contextMenuGroupId: 'hive_folding', contextMenuOrder: i, run: () => run(action),
    });
  });
  const keys = FOLD_ALL.map(({ id, action }): [string, OperationId] => [action, id]);
  return onShortcutKey(keys, run, (event) => event.target instanceof Node && host.contains(event.target) && isMarkdown());
}
