import { createContext } from 'react';
import type { SettingsView } from './settings-sections.js';

/** Opens Settings on a view (#1262): App gives it to the dashboard and to its toasts (#1342), and Settings to its own sections, where it only
 *  changes the view. Undefined in a window with no Settings, a detached one. */
export const OpenSettingsContext = createContext<((view: SettingsView) => void) | undefined>(undefined);
