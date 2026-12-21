import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import type { Variable } from '../src/template-variables.js';
import type { Config, VariableDefinition, VariableValue } from '../src/types.js';
import { removalRefusal, saveRefusal, type VariableBody, withoutVariable, withVariable } from '../src/variable-save.js';
import { combConfig, GITHUB_ENTRY } from './fakes.js';

// What a save of a whole variable refuses, and what it writes (#1262)
const HIVE: Variable[] = [{ name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false }];

function config(definitions: Record<string, VariableDefinition> = {}, globals: Record<string, VariableValue> = {}, own: Record<string, VariableValue> = {}): Config {
  const parsed = parseConfig(combConfig({ sources: [GITHUB_ENTRY] }));
  const [hive] = parsed.comb.workspaces;
  return { ...parsed, variableDefinitions: definitions, variables: globals, comb: { ...parsed.comb, workspaces: [{ ...hive, name: 'a', variables: own }, { ...hive, name: 'b', path: '/b', variables: {} }] } };
}
const refused = (saved: Config, name: string, body: VariableBody): string | undefined => {
  const refusal = saveRefusal(saved, HIVE, name, body);
  return refusal && `${refusal.code} ${refusal.field}`;
};

test('a save refuses a wrong, built-in, taken or unknown name, and a shipped name with a definition (#1262)', () => {
  const saved = config({ e2e: { type: 'text' } });
  const text: VariableBody = { create: true, definition: { type: 'text' }, workspaces: {} };
  assert.equal(refused(saved, '2fast', text), 'name name');
  assert.equal(refused(saved, 'fork', text), 'builtIn name');
  assert.equal(refused(saved, 'e2e', text), 'taken name');
  assert.equal(refused(saved, 'flags', text), 'taken name', 'the Hive\'s names are taken too');
  assert.equal(refused(saved, 'nobody', { workspaces: {} }), 'unknown name');
  assert.equal(refused(saved, 'flags', { definition: { type: 'text' }, workspaces: {} }), 'shipped definition');
  assert.equal(refused(saved, 'flags', { global: 'always', workspaces: { a: 'none' } }), undefined, 'its values are the user\'s');
  assert.equal(refused(saved, 'fresh', text), undefined);
});

test('a save refuses a definition that does not hold, an unknown workspace and a number with no value (#1262)', () => {
  const saved = config();
  const create = (definition: unknown, rest: Partial<VariableBody> = {}): string | undefined =>
    refused(saved, 'x', { create: true, definition: definition as VariableDefinition, workspaces: {}, ...rest });
  assert.equal(create(undefined), 'definition definition');
  assert.equal(create({ type: 'list', values: [] }), 'definition definition');
  assert.equal(create({ type: 'integer', min: 2, max: 1 }, { global: 1 }), 'definition definition');
  assert.equal(create({ type: 'text' }, { workspaces: { gone: 'x' } }), 'workspace workspaces.gone');
  assert.equal(create({ type: 'integer' }), 'noValue global');
  assert.equal(create({ type: 'integer', required: true }), undefined);
  assert.equal(create({ type: 'integer' }, { global: 0 }), undefined);
});

test('a save refuses a value the definition cannot take unless it was already saved as it is (#1262)', () => {
  const saved = config({ tries: { type: 'integer', max: 5 } }, { tries: 9 }, { tries: 'x' });
  assert.equal(refused(saved, 'tries', { global: 9, workspaces: { a: 'x' } }), undefined, 'both were there before');
  assert.equal(refused(saved, 'tries', { global: 8, workspaces: {} }), 'value global');
  assert.equal(refused(saved, 'tries', { global: 1, workspaces: { b: 'x' } }), 'value workspaces.b', 'another workspace\'s saved value is not this one\'s');
  assert.match(saveRefusal(saved, HIVE, 'tries', { global: 8, workspaces: {} })?.error ?? '', /^global must be an integer of at most 5$/);
});

test('withVariable writes the definition and the values together, an absent value removed; withoutVariable clears them all; neither mutates (#1262)', () => {
  const saved = config({ e2e: { type: 'text' } }, { e2e: 'old', keep: 'k' }, { e2e: 'a-old', keep: 'k' });
  const before = structuredClone(saved);
  const next = withVariable(saved, 'e2e', { definition: { type: 'list', values: ['x'] }, workspaces: { b: 'x' } });
  assert.deepEqual(next.variableDefinitions, { e2e: { type: 'list', values: ['x'] } });
  assert.deepEqual(next.variables, { keep: 'k' });
  assert.deepEqual(next.comb.workspaces.map((w) => w.variables), [{ keep: 'k' }, { e2e: 'x' }]);
  assert.deepEqual(withVariable(saved, 'flags', { global: null, workspaces: {} }).variableDefinitions, saved.variableDefinitions, 'the Hive\'s adds no definition');
  const gone = withoutVariable(saved, 'e2e');
  assert.deepEqual([gone.variableDefinitions, gone.variables, gone.comb.workspaces.map((w) => w.variables)], [{}, { keep: 'k' }, [{ keep: 'k' }, {}]]);
  assert.deepEqual(saved, before);
});

test('only the user\'s own variable can be removed (#1262)', () => {
  const saved = config({ e2e: { type: 'text' } });
  assert.equal(removalRefusal(saved, HIVE, 'flags')?.code, 'shipped');
  assert.equal(removalRefusal(saved, HIVE, 'nobody')?.code, 'unknown');
  assert.equal(removalRefusal(saved, HIVE, 'e2e'), undefined);
});

test('a name like __proto__ is an own entry, never the prototype (#1262)', () => {
  const next = withVariable(config(), '__proto__', { create: true, definition: { type: 'text' }, global: 'x', workspaces: {} });
  assert.deepEqual([Object.keys(next.variables), Object.keys(next.variableDefinitions), Object.getPrototypeOf(next.variables) === Object.prototype], [['__proto__'], ['__proto__'], true]);
});
