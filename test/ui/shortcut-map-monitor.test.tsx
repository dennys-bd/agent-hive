import { expect, test } from 'vitest';
import { shortcutMapSections } from '@/lib/shortcut-map';

test('the map has a monitor section between tasks and plugins: the filters on macOS alone, the key that opens the panel, and the focus key as one range with no note (#963, #965, #968)', () => {
  const filters = [
    { label: 'shortcuts.monitorPinned', keys: '⌥1' }, { label: 'shortcuts.monitorActive', keys: '⌥2' }, { label: 'shortcuts.monitorNeedsYou', keys: '⌥3' },
  ];
  for (const [isMac, keys, open, before] of [[true, '⌃1–9', '⌘↵', filters], [false, 'Alt+1–9', 'Ctrl+Shift+Enter', []]] as const) {
    const sections = shortcutMapSections({}, isMac);
    const scopes = sections.map((s) => s.scope);
    expect(scopes.slice(scopes.indexOf('flow'), scopes.indexOf('flow') + 3)).toEqual(['flow', 'monitor', 'plugins']);
    expect(sections.find((s) => s.scope === 'monitor')?.rows).toEqual([...before, { label: 'shortcuts.monitorOpenActivity', keys: open }, { label: 'shortcuts.fixed.focusPanel', keys }]);
  }
});
