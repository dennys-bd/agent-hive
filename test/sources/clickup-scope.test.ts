import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scopeKey } from '../../src/sources/clickup-queries.js';
import { nestedScopes, scopeLevels, scopeOf, scopeOfKey } from '../../src/sources/clickup-scope.js';

test('a scope is its deepest level, and its levels go from the Space down, named as the store names them (#1247)', () => {
  assert.deepEqual(scopeOf({ space: '701', folders: [] }), { kind: 'space', id: '701' });
  assert.deepEqual(scopeOf({ space: '701', folders: ['801', '802'] }), { kind: 'folder', id: '802' });
  assert.deepEqual(scopeOf({ space: '701', folders: ['801'], list: '901' }), { kind: 'list', id: '901' });
  assert.deepEqual(scopeLevels({ space: '701', folders: ['801', '802'], list: '901' }), ['space:701', 'folder:801', 'folder:802', 'list:901']);
  assert.deepEqual(scopeLevels({ space: '701', folders: [] }), ['space:701']);
});

test('a scope reads back from its key, and anything else is no scope (#1248)', () => {
  for (const kind of ['space', 'folder', 'list'] as const) assert.deepEqual(scopeOfKey(scopeKey({ kind, id: '901' })), { kind, id: '901' });
  for (const bad of ['', 'list', 'lists', 'list:', 'task:901', 'list:9/1', 'list:901:2', ' list:901', '901']) assert.equal(scopeOfKey(bad), undefined, bad);
});

const at = (name: string, team: string, space: string, folders: string[] = [], list?: string) =>
  ({ name, team, scope: { space, folders, ...(list === undefined ? {} : { list }) } });

test('nestedScopes answers a List inside a Space and a Folder inside a Folder, by the outer deepest level found anywhere in the inner path (#1249)', () => {
  assert.deepEqual(nestedScopes([at('board', '9001', '701'), at('sprint', '9001', '701', ['801'], '901')]), [{ inner: 'sprint', outer: 'board' }]);
  assert.deepEqual(nestedScopes([at('sub', '9001', '701', ['801', '802']), at('top', '9001', '701', ['801'])]), [{ inner: 'sub', outer: 'top' }]);
  // a Folder moved after one of the two was saved: the paths differ, the Folder is still found
  assert.deepEqual(nestedScopes([at('moved', '9001', '702', ['801'], '901'), at('folder', '9001', '701', ['801'])]), [{ inner: 'moved', outer: 'folder' }]);
});

test('nestedScopes answers nothing for the same scope twice, for two teams, or for two sibling Lists (#1249)', () => {
  assert.deepEqual(nestedScopes([at('a', '9001', '701', ['801'], '901'), at('b', '9001', '701', [], '901')]), []);
  assert.deepEqual(nestedScopes([at('a', '9001', '701'), at('b', '9002', '701', [], '901')]), []);
  assert.deepEqual(nestedScopes([at('a', '9001', '701', [], '901'), at('b', '9001', '701', [], '902')]), []);
});

test('clickup-scope.ts imports nothing but types.ts, so the settings form can import it (#1249)', () => {
  const source = readFileSync(fileURLToPath(new URL('../../../src/sources/clickup-scope.ts', import.meta.url)), 'utf8');
  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['../types.js']);
});
