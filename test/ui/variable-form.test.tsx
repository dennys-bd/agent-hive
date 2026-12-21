import { beforeEach, expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { bodyOf, draftOf, isHeld, limitProblem, ruleOf } from '@/lib/variable-form';
import type { VariablesRead } from '../../src/types';
import { VARIABLES_READ } from './variables-fixtures';

// What the variable's form holds and what its save sends (#1262)
const named = (name: string) => VARIABLES_READ.definitions.find((v) => v.name === name);
beforeEach(() => setLanguage('en'));

test('a form saved untouched sends what was saved, a wrong value and an explicit null included (#1262)', () => {
  const read: VariablesRead = { ...VARIABLES_READ, globals: { previewHost: null } };
  for (const [name, values] of [['fixTries', { workspaces: { 'hive-site': 0 } }], ['previewHost', { definition: { type: 'text' }, global: null, workspaces: {} }]] as const) {
    expect(bodyOf(draftOf(named(name), read), named(name), read)).toEqual(values);
  }
});

test('a new variable sends its definition, its options once each, and only the values typed (#1262)', () => {
  const draft = { ...draftOf(undefined, VARIABLES_READ), name: 'mode', type: 'list' as const, values: 'x\n\n y \nx', global: 'x', workspaces: { 'agent-hive': '', 'hive-site': 'y' } };
  expect(bodyOf(draft, undefined, VARIABLES_READ)).toEqual({ create: true, definition: { type: 'list', values: ['x', 'y'] }, global: 'x', workspaces: { 'hive-site': 'y' } });
});

test('a type changed reads the untouched values in the new type, and keeps the one it cannot take (#1262)', () => {
  const read: VariablesRead = { ...VARIABLES_READ, globals: { previewHost: '3' }, variables: { 'agent-hive': { previewHost: 'many' }, 'hive-site': {} } };
  const draft = { ...draftOf(named('previewHost'), read), type: 'integer' as const };
  expect(bodyOf(draft, named('previewHost'), read)).toMatchObject({ definition: { type: 'integer' }, global: 3, workspaces: { 'agent-hive': 'many' } });
  expect(bodyOf({ ...draft, type: 'boolean' }, named('previewHost'), read).workspaces).toEqual({ 'agent-hive': 'many' });
});

test('a wrong limit or a number typed wrong holds the save; one saved that way does not (#1262)', () => {
  const tries = { ...draftOf(named('fixTries'), VARIABLES_READ) };
  expect(isHeld(tries, tries)).toBe(false);
  expect(isHeld({ ...tries, global: '0' }, tries)).toBe(true);
  expect(isHeld({ ...tries, global: '2' }, tries)).toBe(false);
  expect(limitProblem({ ...tries, min: '1.5' }, 'min')).toBe('variables.wrong.integer');
  const crossed = { ...tries, min: '5', max: '2' };
  expect(limitProblem(crossed, 'max')).toBe('variables.form.belowMin');
  expect(ruleOf(crossed)).toEqual({ type: 'integer' });
  expect(isHeld(crossed, tries)).toBe(true);
});
