import { test } from 'node:test';
import assert from 'node:assert/strict';
import { muxManifestName, parseManifest } from '../src/lsp-mux-manifest.js';

const GOOD = {
  primary: { command: '/n/node', args: ['/s/tsserver.js', '--stdio'] },
  checkers: [
    { id: 'eslint', hive: { command: '/n/node', args: ['/s/eslint.js', '--stdio'] } },
    { id: 'biome', project: { candidates: ['node_modules/.bin/biome'], args: ['lsp-proxy'] } },
  ],
};

test('parseManifest reads what renderWorkerLsp writes (F5F62API-1)', () => {
  assert.deepEqual(parseManifest(JSON.stringify(GOOD)), GOOD);
});

test('parseManifest refuses text that is not JSON, an unknown key, a checker with nothing to launch, no checker and a bad id, naming no value (F5F62API-1)', () => {
  const bad = [
    'not json',
    JSON.stringify({ ...GOOD, extra: 1 }),
    JSON.stringify({ ...GOOD, checkers: [{ id: 'eslint' }] }),
    JSON.stringify({ ...GOOD, checkers: [] }),
    JSON.stringify({ ...GOOD, checkers: [{ id: '../x', hive: GOOD.primary }] }),
    JSON.stringify({ ...GOOD, primary: { command: '', args: [] } }),
  ];
  for (const text of bad) {
    const parsed = parseManifest(text);
    assert.ok('failure' in parsed, text);
    assert.equal(parsed.failure.includes('/n/node'), false, 'no command in the line');
  }
});

test('muxManifestName names the file after the entry\'s binary (F5F62API-1)', () => {
  assert.equal(muxManifestName('typescript-language-server'), 'mux-typescript-language-server.json');
});
