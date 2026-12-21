import { createContext } from 'react';
import type { SettingsView } from './settings-sections.js';

/** Opens Settings on a view (#1262): App gives it to the dashboard, and Settings to its own sections, where it only changes the view. */
export const OpenSettingsContext = createContext<(view: SettingsView) => void>(() => undefined);
