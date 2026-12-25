import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const UI = new URL('../src/ui/', import.meta.url); // this file runs from dist/test/: the built pages are in dist/src/ui/

test('the start failure page is in the build, with a CSP of its own and assets that resolve from disk (#1321)', () => {
  const html = readFileSync(new URL('start-failure.html', UI), 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'; script-src/);
  const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(([, path]) => path);
  assert.ok(assets.some((path) => path.endsWith('.js')) && assets.some((path) => path.endsWith('.css')), html);
  for (const path of assets) {
    assert.match(path, /^\.\/assets\//);
    assert.ok(existsSync(new URL(path, UI)), path);
  }
});
