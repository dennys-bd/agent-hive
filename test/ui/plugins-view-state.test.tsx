import { expect, test } from 'vitest';
import { readPluginsView, writePluginsView } from '@/lib/plugins-view-state';
import { readView, resetViewState } from '@/lib/view-state';

test('nothing saved reads as the margin closed in visual mode; a malformed field falls back alone (#1233)', () => {
  expect(readPluginsView()).toEqual({ isMarginOpen: false, mode: 'visual' });
  resetViewState({ pluginsView: { isMarginOpen: 'yes', mode: 'text' } });
  expect(readPluginsView()).toEqual({ isMarginOpen: false, mode: 'text' });
  resetViewState({ pluginsView: { isMarginOpen: true, mode: 'code' } });
  expect(readPluginsView()).toEqual({ isMarginOpen: true, mode: 'visual' });
  resetViewState({ pluginsView: ['text'] });
  expect(readPluginsView()).toEqual({ isMarginOpen: false, mode: 'visual' });
});

test('a write keeps the other field (#1233)', () => {
  writePluginsView({ mode: 'text' });
  writePluginsView({ isMarginOpen: true });
  expect(readView('pluginsView')).toEqual({ isMarginOpen: true, mode: 'text' });
});
