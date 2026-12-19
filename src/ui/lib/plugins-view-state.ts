// The plugins view's habits (#1233): whether the annotations margin is open and the editor's mode, one value for every item and workspace, in
// the view state (#484), never a setting. Each field is read on its own, so one malformed field never resets the other.
import type { EditorMode } from './template-view.js';
import { readView, writeView } from './view-state.js';

export interface PluginsViewState { isMarginOpen: boolean; mode: EditorMode }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What was last on screen; nothing saved reads as the margin closed and the visual mode. */
export function readPluginsView(): PluginsViewState {
  const value = readView('pluginsView');
  const saved = isRecord(value) ? value : {};
  return { isMarginOpen: saved.isMarginOpen === true, mode: saved.mode === 'text' ? 'text' : 'visual' };
}

export const writePluginsView = (change: Partial<PluginsViewState>): void => writeView('pluginsView', { ...readPluginsView(), ...change });
