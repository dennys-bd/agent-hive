import { expect, test } from 'vitest';
import { shortcutMapSections } from '@/lib/shortcut-map';

test('the map has a monitor section between tasks and plugins, with the focus key as one range on macOS and off it (#963)', () => {
  for (const [isMac, keys] of [[true, '⌃1–9'], [false, 'Alt+1–9']] as const) {
    const sections = shortcutMapSections({}, isMac);
    const scopes = sections.map((s) => s.scope);
    expect(scopes.slice(scopes.indexOf('flow'), scopes.indexOf('flow') + 3)).toEqual(['flow', 'monitor', 'plugins']);
    expect(sections.find((s) => s.scope === 'monitor')?.rows).toEqual([{ label: 'shortcuts.fixed.focusPanel', keys }]);
  }
});
