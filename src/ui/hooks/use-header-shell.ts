import type { ReactNode } from 'react';
import type { CenterMode } from '@/hooks/use-activity';
import type { MessageKey } from '@/i18n';
import type { Activity } from '@/lib/activities';
import type { PanelId, Side, ViewLayout } from '@/lib/dock-layout';
import { openSearch } from '@/lib/search-query';

/** A pane the right side shows (#221): the activity sidebar's arquivos, busca (#868) and detalhes, and plugins' variáveis (#313). */
export type RightPane = 'files' | 'search' | 'details' | 'variables';
type SidePane = Exclude<RightPane, 'variables'>; // the activity sidebar's own tabs

/** What MainDock hands the window header (#221): the center's view, the layout DockFrame draws, whether the right column shows, the activity's
 * bar, the right panes and whether the right side can open at all. Here rather than in MainDock, which is at its line limit. */
export interface HeaderShell {
  center: CenterMode;
  layout: ViewLayout; // frameLayout: the home's hidden right side reads as closed
  rightShown: boolean;
  bar?: ReactNode; // the activity's bar content, absent with no activity
  panes: { active?: RightPane; enabled: Record<RightPane, boolean>; pick(pane: RightPane): void };
  canOpenRight: boolean; // false on the home and beside a plugins list, update or mcp screen (#492)
}

interface ShellArgs {
  center: CenterMode; current?: Activity; layout: ViewLayout; isRightHidden: boolean; bar?: ReactNode; sideTab: SidePane;
  setSideTab(tab: SidePane): void; activateTab(id: PanelId): void; close(side: Side): void;
}

/** The tooltip of a pane the shown view never has (#313, #461, #963): every pane in benchmark and in the monitor, the others in plugins; undefined
 * while the pane is the view's. variáveis needs none: the header renders it in plugins alone (#1036). */
export function paneHint(center: CenterMode, pane: RightPane): MessageKey | undefined {
  if (pane === 'variables') return undefined;
  return center === 'plugins' || center === 'benchmark' || center === 'monitor' ? 'header.pane.unavailable' : undefined;
}

// The pane the right group shows today: variáveis in plugins (#313), Detalhes under the flow; under atividades the side's tab on a task's
// activity and arquivos alone on a local one (#633), and busca on either (#868); none on the home, which hides the side
function activePane(center: CenterMode, current: Activity | undefined, sideTab: SidePane): RightPane | undefined {
  if (center === 'benchmark' || center === 'monitor') return undefined; // #461, #963: the right column has no pane yet; panel-right opens it empty
  if (center === 'plugins') return 'variables';
  if (center === 'automation') return 'details';
  if (current === undefined) return undefined;
  return current.kind === 'task' || sideTab === 'search' ? sideTab : 'files';
}

/** The header's shell (#221), from what MainDock already holds. The active icon closes the right side, as the group's × does; another opens it
 * on its pane. The pick survives under the flow but its bar does not: the flow and the home have none, so the center column stays empty. */
export function useHeaderShell({ center, current, layout, isRightHidden, bar, sideTab, setSideTab, activateTab, close }: ShellArgs): HeaderShell {
  const isActivities = center === 'activities';
  const active = activePane(center, current, sideTab);
  const pick = (pane: RightPane): void => {
    if (pane === active) {
      close('right');
      return;
    }
    activateTab('detail');
    if (pane !== 'variables') setSideTab(pane);
    if (pane === 'search') openSearch({ isReplace: false }); // the field no longer focuses itself as it mounts (#968)
  };
  const hasWork = isActivities && current !== undefined;
  const enabled = { files: hasWork, search: hasWork, details: center === 'automation' || (isActivities && current?.kind === 'task'), variables: center === 'plugins' };
  return {
    center, layout, bar: isActivities ? bar : undefined, canOpenRight: !isRightHidden, // nothing to open on the home, nor beside a plugins list, update or mcp screen (#492)
    rightShown: layout.open.right, // Detalhes is always the right group (#295)
    panes: { active, enabled, pick },
  };
}
