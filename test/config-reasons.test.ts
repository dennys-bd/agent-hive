import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuth, parseConfig, parseSource, requireInt } from '../src/config.js';
import { type Reason, ReasonError } from '../src/reason.js';
import type { ErrorTextKey, TextValues } from '../src/ui/error-texts.js';

// One bad value per validator (#1321): the error carries its key and its values. The messages are the validators' own tests'
const reason = (key: ErrorTextKey, values?: TextValues): Reason => (values === undefined ? { kind: 'config', key } : { kind: 'config', key, values });

const CASES: [what: string, run: () => unknown, reason: Reason][] = [
  ['config.ts', () => requireInt(-1, 'n'), reason('config.problem.nonNegativeInt', { field: 'n' })],
  ['config.ts, a list of values', () => parseAuth({}), reason('config.problem.requiredOneOf', { field: 'auth.github', values: 'cli, api' })],
  ['config.ts, a source', () => parseSource('x', 'source', []), reason('config.problem.object', { field: 'source' })],
  ['config.ts, no field', () => parseConfig('x'), reason('config.problem.root')],
  ['config.ts, a moved key', () => parseConfig({ board: 1 }), reason('config.problem.movedTo', { field: 'board', to: 'comb.board' })],
];

for (const [what, run, expected] of CASES) {
  test(`a refused value carries its reason: ${what} (#1321)`, () => {
    assert.throws(run, (err: unknown) => {
      assert.ok(err instanceof ReasonError, String(err));
      assert.deepEqual(err.reason, expected);
      return true;
    });
  });
}
