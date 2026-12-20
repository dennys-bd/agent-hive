import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopeLevels, scopeOf } from '../../src/sources/clickup-scope.js';

test('a scope is its deepest level, and its levels go from the Space down, named as the store names them (#1247)', () => {
  assert.deepEqual(scopeOf({ space: '701', folders: [] }), { kind: 'space', id: '701' });
  assert.deepEqual(scopeOf({ space: '701', folders: ['801', '802'] }), { kind: 'folder', id: '802' });
  assert.deepEqual(scopeOf({ space: '701', folders: ['801'], list: '901' }), { kind: 'list', id: '901' });
  assert.deepEqual(scopeLevels({ space: '701', folders: ['801', '802'], list: '901' }), ['space:701', 'folder:801', 'folder:802', 'list:901']);
  assert.deepEqual(scopeLevels({ space: '701', folders: [] }), ['space:701']);
});
