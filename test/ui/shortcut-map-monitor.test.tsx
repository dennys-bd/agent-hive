import { expect, test } from 'vitest';
import { shortcutMapSections } from '@/lib/shortcut-map';

const row = (id: string, keys: string) => ({ label: `shortcuts.${id}`, keys });
const MAC_ROWS = [
  row('monitorPinned', '⌥1'), row('monitorActive', '⌥2'), row('monitorNeedsYou', '⌥3'), row('monitorOpen', '⌘↵'), row('monitorExpand', '⌘⇧↵'), row('monitorSleep', '⌘.'), row('monitorOrganize', '⌘⇧O'),
];
const OTHER_ROWS = [row('monitorOpen', 'Ctrl+Shift+Enter'), row('monitorExpand', 'Ctrl+Alt+Shift+Enter'), row('monitorSleep', 'Ctrl+Shift+.'), row('monitorOrganize', 'Ctrl+Shift+O')];

test('the map has a monitor section between tasks and plugins: the filters on macOS alone, the focused panel\'s keys everywhere, and the focus key as one range with no note (#963, #965, #966)', () => {
  for (const [isMac, keys, before] of [[true, '⌃1–9', MAC_ROWS], [false, 'Alt+1–9', OTHER_ROWS]] as const) {
    const sections = shortcutMapSections({}, isMac);
    const scopes = sections.map((s) => s.scope);
    expect(scopes.slice(scopes.indexOf('flow'), scopes.indexOf('flow') + 3)).toEqual(['flow', 'monitor', 'plugins']);
    expect(sections.find((s) => s.scope === 'monitor')?.rows).toEqual([...before, row('fixed.focusPanel', keys)]);
  }
});
