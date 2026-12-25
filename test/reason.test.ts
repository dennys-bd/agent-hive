import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configError, failField, isProblem, problem, problemText, ReasonError, reasonOf, startError } from '../src/reason.js';

const ABSOLUTE = { kind: 'config', key: 'config.problem.absolutePath', values: { field: 'comb.workspaces[1].path' } } as const;

test('a ReasonError keeps a given message and takes the English text without one (#1321)', () => {
  assert.equal(new ReasonError(ABSOLUTE, 'as it was').message, 'as it was');
  assert.equal(new ReasonError(ABSOLUTE).message, '"comb.workspaces[1].path" must be an absolute path');
  assert.deepEqual(startError('config.problem.required', 'given', { field: 'x' }).reason, { kind: 'start', key: 'config.problem.required', values: { field: 'x' } });
});

test('configError puts the file\'s name in front, and failField throws it with the field as a value (#1321)', () => {
  const err = configError(problem('absolutePath', { field: 'comb.workspaces[1].path' }));
  assert.equal(err.message, 'hive.config.json: "comb.workspaces[1].path" must be an absolute path');
  assert.deepEqual(err.reason, ABSOLUTE);
  assert.throws(() => failField('comb', 'required'), { message: 'hive.config.json: "comb" is required' });
  assert.equal(problemText(problem('required', { field: 'comb' })), '"comb" is required');
});

test('isProblem tells a problem from a parsed value, a list and undefined (#1321)', () => {
  assert.equal(isProblem(problem('required', { field: 'x' })), true);
  for (const value of [undefined, null, 'x', [], { off: [], servers: [] }]) assert.equal(isProblem(value), false, JSON.stringify(value));
});

test('reasonOf takes only a known kind, an own key of the dictionary and string or number values (#1321)', () => {
  assert.deepEqual(reasonOf(JSON.parse(JSON.stringify(ABSOLUTE))), ABSOLUTE);
  assert.deepEqual(reasonOf({ kind: 'start', key: 'config.problem.required', extra: 1 }), { kind: 'start', key: 'config.problem.required' });
  const refused: unknown[] = [
    undefined, null, 'x', [], { ...ABSOLUTE, kind: 'other' }, { ...ABSOLUTE, key: 'toString' }, { ...ABSOLUTE, key: 'nope' },
    { ...ABSOLUTE, values: { field: {} } }, { ...ABSOLUTE, values: 'x' }, { ...ABSOLUTE, values: null },
  ];
  for (const value of refused) assert.equal(reasonOf(value), undefined, JSON.stringify(value));
});
