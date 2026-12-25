import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { definitionProblemText } from '../src/template-declaration.js';
import { parseTemplate } from '../src/template.js';
import { definitionsOf, namesRead, savedValueProblem, valueFor, valueProblem, valueSource, type Variable } from '../src/template-variables.js';

// A variable on its own (#1262): whose it is, the order its value is read in, and which values it takes
const HIVE: Variable = { name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false };

test('definitionsOf puts the Hive\'s first and lets it win over a user\'s of the same name (#1262)', () => {
  const all = definitionsOf([HIVE], { flags: { type: 'text' }, e2e: { type: 'text', required: true } });
  assert.deepEqual(all, [HIVE, { name: 'e2e', owner: 'user', type: 'text', default: null, required: true }]);
});

test('a value is the workspace\'s, else the global one, else the Hive\'s, an explicit null counting at each step (#1262)', () => {
  const read = (variables: Record<string, string | null>, globals: Record<string, string | null>) => {
    const levels = { variables, globals };
    return [valueSource(HIVE, levels), valueFor(HIVE, levels)];
  };
  assert.deepEqual(read({ flags: 'always' }, { flags: 'none' }), ['workspace', 'always']);
  assert.deepEqual(read({ flags: null }, { flags: 'always' }), ['workspace', null]);
  assert.deepEqual(read({}, { flags: 'always' }), ['global', 'always']);
  assert.deepEqual(read({}, { flags: null }), ['global', null]);
  assert.deepEqual(read({}, {}), ['default', 'none']);
});

test('valueProblem says what each type takes; null is a value of every type but the integer (#1262)', () => {
  assert.equal(valueProblem({ type: 'text' }, 3), 'must be text');
  assert.equal(valueProblem({ type: 'boolean' }, 'yes'), 'must be true or false');
  assert.equal(valueProblem(HIVE, 'x'), 'must be one of none, always');
  assert.equal(valueProblem({ type: 'integer', min: 1, max: 5 }, 9), 'must be an integer from 1 to 5');
  assert.equal(valueProblem({ type: 'integer', min: 1 }, 0), 'must be an integer of at least 1');
  for (const type of ['text', 'boolean', 'list'] as const) assert.equal(valueProblem({ type }, null), undefined, type);
  assert.equal(valueProblem({ type: 'integer' }, null), 'must be an integer');
});

test('savedValueProblem checks a value read from the config, never the default, and leaves a required null to the missing check (#1262)', () => {
  assert.equal(savedValueProblem(HIVE, { variables: { flags: 'x' }, globals: {} }), 'must be one of none, always');
  assert.equal(savedValueProblem({ ...HIVE, default: 'x' }, { variables: {}, globals: {} }), undefined);
  assert.equal(savedValueProblem({ name: 'n', owner: 'user', type: 'integer', default: null, required: true }, { variables: { n: null }, globals: {} }), undefined);
});

test('definitionProblem names the first thing wrong with a definition (#1262)', () => {
  const SHAPE = 'must be a definition: type, values, min, max, required';
  const cases: [unknown, string | undefined][] = [
    [{ type: 'text' }, undefined], [{ type: 'list', values: ['a'] }, undefined], [{ type: 'integer', min: 1, max: 1 }, undefined], [{ type: 'boolean', required: true }, undefined],
    ['x', SHAPE], [{ type: 'text', default: 'a' }, SHAPE], [{ type: 'text', required: false }, SHAPE],
    [{}, 'type must be text, list, boolean or integer'], [{ type: 'number' }, 'type must be text, list, boolean or integer'],
    [{ type: 'list' }, 'values must be a non-empty list of distinct strings'], [{ type: 'list', values: ['a', 'a'] }, 'values must be a non-empty list of distinct strings'],
    [{ type: 'text', values: ['a'] }, 'values are for a list'], [{ type: 'text', min: 1 }, 'min and max are for an integer'],
    [{ type: 'integer', min: 0.5 }, 'min must be an integer'], [{ type: 'integer', max: 'x' }, 'max must be an integer'], [{ type: 'integer', min: 2, max: 1 }, 'min must not be above max'],
  ];
  for (const [raw, problem] of cases) assert.equal(definitionProblemText(raw), problem, JSON.stringify(raw));
});

test('namesRead answers every name the body reads in any branch, each with its file lines, and nothing for a body that does not parse (#1262)', () => {
  const parsed = parseTemplate('---\nname: x\n---\n{% if quick %}{{ a }}{% else %}{{ b }} {{ fork.pr }}{% endif %}\n{{ a }} {{ a }}\n');
  assert.deepEqual([...namesRead(parsed)].sort(), [['a', [4, 5]], ['b', [4]], ['fork', [4]], ['quick', [4]]]);
  assert.deepEqual([...namesRead(parseTemplate('{% if a %}\n'))], []);
});

test('src/template-variables.ts imports nothing from node, so the UI can bundle it as is (#1262)', () => {
  const source = readFileSync(fileURLToPath(new URL('../../src/template-variables.ts', import.meta.url)), 'utf8');
  assert.deepEqual([...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['liquidjs', './template.js', './types.js'], 'the second is a type only');
});
