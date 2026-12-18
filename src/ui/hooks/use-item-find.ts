// The find of the plugins view's open item (#1233): ⌘F opens Monaco's own find on its text.
import type { editor } from 'monaco-editor';
import { useEffect } from 'react';
import { isSettingsClosed, onShortcutKey } from '@/lib/dock-layout';

type View = editor.IStandaloneCodeEditor;

/** ⌘F, the sidebar's searchPlugins, opens the find of `view` while it stands, wherever the focus is in the plugins view; Monaco focuses its
 * own field. The sidebar leaves the key while an item is open. */
export function useItemFind(view: View | undefined): void {
  useEffect(() => (view === undefined ? undefined : onShortcutKey([[true, 'searchPlugins']], () => void view.getAction('actions.find')?.run(), isSettingsClosed)), [view]);
}
