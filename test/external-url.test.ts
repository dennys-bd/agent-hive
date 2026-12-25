import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardLinks, isOpenableExternal } from '../src/external-url.js';

test('only http, https and mailto links leave the app; file, custom schemes and text that is not a URL stay (#780)', () => {
  for (const url of ['https://example.com/a?b=1', 'http://localhost:3000', 'mailto:a@b.co', 'HTTPS://EXAMPLE.COM']) assert.equal(isOpenableExternal(url), true, url);
  for (const url of ['file:///etc/passwd', 'vscode://x/y', 'javascript:alert(1)', 'smb://host/share', 'not a url', '']) assert.equal(isOpenableExternal(url), false, url);
});

test('guardLinks opens links in the browser, keeps the page\'s own origin, and lets nothing else navigate (#1321)', () => {
  const opened: string[] = [];
  const errors: string[] = [];
  let openWindow: ((details: { url: string }) => { action: 'deny' }) | undefined;
  let navigate: ((event: { preventDefault(): void }, url: string) => void) | undefined;
  guardLinks({ setWindowOpenHandler: (handler) => { openWindow = handler; }, on: (_event, listener) => { navigate = listener; } }, 'http://127.0.0.1:1',
    async (url) => { opened.push(url); }, { error: (message) => { errors.push(message); } });
  const prevented = (url: string): boolean => {
    let isPrevented = false;
    navigate?.({ preventDefault: () => { isPrevented = true; } }, url);
    return isPrevented;
  };

  assert.deepEqual(openWindow?.({ url: 'https://gitforwindows.org' }), { action: 'deny' });
  assert.equal(prevented('http://127.0.0.1:1/x'), false);
  assert.equal(prevented('https://a.co'), true);
  assert.equal(prevented('file:///etc/passwd'), true);
  assert.deepEqual(opened, ['https://gitforwindows.org', 'https://a.co']);
  assert.equal(errors.length, 1);
  assert.doesNotMatch(errors[0], /passwd/, 'never the URL');
});
