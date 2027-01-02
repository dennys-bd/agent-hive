import { flushSync } from 'react-dom';
import type { IdleActivity } from '@/lib/monitor-health';
import { focusPanel, readMonitorFocus } from '@/lib/monitor-focus';
import { updateMonitorView, withSection, withWorkspaceOpen } from '@/lib/monitor-view';

// Compared one by one: a key is any text, and jsdom has no CSS.escape to put it in a selector
const rowOf = (key: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[data-monitor-row]')].find((row) => row.dataset.monitorRow === key);

/** A name of the alert pressed (#984): its panel takes the focus when it is in view; else its row shows in atividades, opened if it was closed.
 * flushSync, since the row of a closed workspace is drawn only once the state is. */
export function revealActivity({ key, workspace }: Pick<IdleActivity, 'key' | 'workspace'>): void {
  if (readMonitorFocus().inView.includes(key)) {
    focusPanel(key);
    return;
  }
  flushSync(() => updateMonitorView((view) => withWorkspaceOpen(withSection(view, 'activities', { isOpen: true }), workspace, true)));
  const row = rowOf(key);
  row?.scrollIntoView({ block: 'nearest' });
  row?.focus({ preventScroll: true });
}
