import { afterEach, expect, test, vi } from 'vitest';
import { isInDialog, isWindows } from '@/lib/shortcut-bindings';

afterEach(() => vi.restoreAllMocks());

test('isWindows is true for a Windows navigator and false for macOS, Linux and jsdom\'s empty platform (#648)', () => {
  expect(isWindows()).toBe(false); // jsdom's ''
  for (const [platform, expected] of [['Win32', true], ['MacIntel', false], ['Linux x86_64', false]] as const) {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    expect(isWindows(), platform).toBe(expected);
  }
});

test('isInDialog is true inside a dialog and inside a confirm, and nowhere else (#966)', () => {
  for (const [role, expected] of [['dialog', true], ['alertdialog', true], ['region', false]] as const) {
    const box = document.createElement('div');
    box.setAttribute('role', role);
    const button = box.appendChild(document.createElement('button'));
    expect(isInDialog(button), role).toBe(expected);
  }
});
