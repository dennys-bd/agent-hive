import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docsStayLocal } from '../src/docs-delivery.js';
import { HIVE_VARIABLES } from './variables.js';

test('docs stay local only under none: the workspace\'s value over the global one, the global over the default, and a value that does not fit is the default (#1352)', () => {
  const at = (variables: Record<string, string>, globals: Record<string, string> = {}): boolean => docsStayLocal({ variables, globals, definitions: HIVE_VARIABLES });
  assert.equal(at({}), false, 'commit is the default');
  assert.equal(at({}, { docsDelivery: 'none' }), true);
  assert.equal(at({ docsDelivery: 'push' }, { docsDelivery: 'none' }), false);
  assert.equal(at({ docsDelivery: 'none' }, { docsDelivery: 'pr' }), true);
  assert.equal(at({ docsDelivery: 'nothing' }), false);
  assert.equal(docsStayLocal({ variables: { docsDelivery: 'none' }, globals: {}, definitions: [] }), false, 'a plugin with no such variable delivers as before');
});
