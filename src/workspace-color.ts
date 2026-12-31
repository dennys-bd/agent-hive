// The colour a new workspace gets (#78), for a new row of Settings and for one the Hive creates (#1400).
import { WORKSPACE_PRESET_COLORS } from './types.js';

/** The first preset no row uses; once all 7 are taken the list restarts, by row count. */
export function nextWorkspaceColor(rows: readonly { color: string }[]): string {
  const used = new Set(rows.map((row) => row.color));
  return WORKSPACE_PRESET_COLORS.find((color) => !used.has(color)) ?? WORKSPACE_PRESET_COLORS[rows.length % WORKSPACE_PRESET_COLORS.length];
}
