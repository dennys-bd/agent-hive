import { createContext, useContext } from 'react';
import { EDITOR_DEFAULTS, type EditorConfig, type LanguageId, type MachineId } from '../../types';

/** What the editor pane knows of Settings › editor (#780): the saved config, and how `instalar {server}` opens a language there, for the
 * machine the server is missing on (#1347). */
export interface EditorLanguages { editor: EditorConfig; openLanguage?(language: LanguageId, machine?: MachineId): void }
export const EditorLanguagesContext = createContext<EditorLanguages>({ editor: EDITOR_DEFAULTS });
export const useEditorLanguages = (): EditorLanguages => useContext(EditorLanguagesContext);
