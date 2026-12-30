import { fireEvent } from '@testing-library/react';
import type { editor, languages } from 'monaco-editor';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import { afterEach, expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { attachMarkdownFolding, registerMarkdownFolding } from '@/lib/monaco-markdown';
import { FakeEditor, FakeModel, resetMonacoFakes } from './monaco-fake';

afterEach(() => { resetMonacoFakes(); document.body.replaceChildren(); });

const modelOf = (text: string): editor.ITextModel => monaco.editor.createModel(text, 'markdown'); // the real one: Monaco's own ranges read it

test('the markdown provider answers the headings, the nested lists and the region markers', () => {
  const registered: { language: unknown; provider: languages.FoldingRangeProvider }[] = [];
  registerMarkdownFolding({ registerFoldingRangeProvider: (language, provider) => { registered.push({ language, provider }); return { dispose: () => undefined }; } });
  expect(registered.map(({ language }) => language)).toEqual(['markdown']);
  const model = modelOf('# One\n\n- item\n  - nested\n  - again\n\n<!-- region -->\ntext\n<!-- endregion -->\n\n## Inner\n\nb');
  const token = {} as Parameters<languages.FoldingRangeProvider['provideFoldingRanges']>[2];
  const ranges = registered[0].provider.provideFoldingRanges(model, {}, token) as languages.FoldingRange[];
  const lines = ranges.map(({ start, end }) => `${start}-${end}`);
  // The list's range takes the blank line under it: Monaco's own rule outside off-side languages
  expect(lines).toEqual(expect.arrayContaining(['1-13', '11-13', '3-6', '7-9']));
});

function attached(language: string): { view: FakeEditor; inside: HTMLElement; detach: () => void } {
  const host = document.body.appendChild(document.createElement('div'));
  const inside = host.appendChild(document.createElement('textarea'));
  const view = new FakeEditor(host, new FakeModel('# One\n\na', language), () => undefined, 'ui-monospace');
  return { view, inside, detach: attachMarkdownFolding(view as unknown as editor.IStandaloneCodeEditor, host) };
}
const press = (target: Element, code: 'BracketLeft' | 'BracketRight'): void => {
  fireEvent.keyDown(target, { key: code === 'BracketLeft' ? '{' : '}', code, ctrlKey: true, altKey: true, shiftKey: true });
};

test('a markdown editor always shows its fold controls and offers both items in the menu, only over markdown', () => {
  setLanguage('pt');
  const { view } = attached('markdown');
  expect(view.showFoldingControls).toBe('always');
  expect(view.actions.map(({ id, label, precondition }) => [id, label, precondition])).toEqual([
    ['hive.foldAll', 'recolher todas as seções', 'editorLangId == markdown'], ['hive.unfoldAll', 'expandir todas as seções', 'editorLangId == markdown'],
  ]);
  expect(new Set(view.actions.map((action) => action.contextMenuGroupId))).toEqual(new Set(['hive_folding']));
  expect(attached('typescript').view.showFoldingControls).toBeUndefined();
});

test('the keys run Monaco\'s fold all and unfold all with the focus in the editor, until it ends', () => {
  const { view, inside, detach } = attached('markdown');
  press(inside, 'BracketLeft');
  press(inside, 'BracketRight');
  expect(view.ran).toEqual(['editor.foldAll', 'editor.unfoldAll']);
  press(document.body, 'BracketLeft');
  detach();
  press(inside, 'BracketLeft');
  expect(view.ran).toHaveLength(2);
});

test('another language\'s editor leaves the keys alone', () => {
  const { view, inside } = attached('typescript');
  press(inside, 'BracketLeft');
  expect(view.ran).toEqual([]);
});
