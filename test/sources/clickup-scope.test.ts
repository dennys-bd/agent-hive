import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopeKey } from '../../src/sources/clickup-queries.js';
import { scopeLevels, scopeOf, scopeOfKey } from '../../src/sources/clickup-scope.js';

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
