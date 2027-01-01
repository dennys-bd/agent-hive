import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scriptName } from '../src/health/script-name.js';

test('a script inside node_modules goes by its package, one in .bin or outside by its file (#978)', () => {
  assert.equal(scriptName('node', ['/w/node_modules/.pnpm/vitest@5.0.0/node_modules/vitest/dist/workers/forks.js']), 'vitest');
  assert.equal(scriptName('node', ['/w/node_modules/@scope/tool/cli.mjs']), 'tool');
  assert.equal(scriptName('node', ['/w/node_modules/.bin/tsc', '-p', '.']), 'tsc');
  assert.equal(scriptName('node', ['/w/node_modules/.bin/../vitest/vitest.mjs']), 'vitest');
  assert.equal(scriptName('node', ['C:\\w\\server.cjs']), 'server');
  assert.equal(scriptName('python3.12', ['manage.py', 'runserver']), 'manage');
});

test('flags before the script are passed over, with the value of the ones that take one (#978)', () => {
  assert.equal(scriptName('node', ['--enable-source-maps', '--require', './hook/register.js', '/w/app.js']), 'app');
  assert.equal(scriptName('node', ['--max-old-space-size', '4096', '/w/app.js']), 'app');
  assert.equal(scriptName('python3', ['-m', 'pytest', 'tests/a.py']), 'pytest');
});

test('code, a program that is no interpreter, and words after the script\'s place give no name (#978)', () => {
  for (const argv of [['-e', 'fetch("https://x/secret.js")'], ['-pe', 'a/b.js'], ['--eval=go', 'a/b.js'], ['eval', 'a/b.js'], ['server', '--token', 'AB/CD'],
    ['--inspect', 'server', '--token', 'AB/CDsecret'], ['-u', 'serve', '--key', 'ab/SECRET+x']]) {
    assert.equal(scriptName('node', argv), undefined, argv.join(' '));
  }
  assert.equal(scriptName('psql', ['postgres://user:pass@host/db']), undefined);
  assert.equal(scriptName('node', []), undefined);
});

test('a name outside the allowed characters, or too long, is dropped (#978)', () => {
  assert.equal(scriptName('node', ['/w/a=b.js']), undefined);
  assert.equal(scriptName('node', [`/w/${'a'.repeat(65)}.js`]), undefined);
});
