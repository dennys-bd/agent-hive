import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { boxText, itemsText, menuLabel } from '../src/ui/lib/open-work-text.js';
import { setLanguage } from '../src/ui/i18n.js';
import type { OpenWorkGroup, OpenWorkItem } from '../src/types.js';

beforeEach(() => setLanguage('en'));

const ITEMS: OpenWorkItem[] = [{ kind: 'terminal' }, { kind: 'command', name: 'test' }, { kind: 'stage', name: 'Dev' }, { kind: 'session' }, { kind: 'terminal' }];
const groupsOf = (n: number): OpenWorkGroup[] => Array.from({ length: n }, (_, i) => ({ title: `#${i + 1} Task`, items: [{ kind: 'session' }] }));
const namesOf = (n: number): string[] => Array.from({ length: n }, (_, i) => `E${i + 1}`);

test('itemsText: stages by name, sessions and terminals by count, commands by name, in both languages (#1201)', () => {
  assert.equal(itemsText(ITEMS), 'Dev stage, 1 free session, 2 terminals, command test');
  assert.equal(itemsText([{ kind: 'stage' }, { kind: 'session' }, { kind: 'session' }, { kind: 'terminal' }]), 'stage, 2 free sessions, 1 terminal');
  setLanguage('pt');
  assert.equal(itemsText(ITEMS), 'etapa Dev, 1 sessão livre, 2 terminais, comando test');
  assert.equal(itemsText([{ kind: 'stage' }, { kind: 'session' }, { kind: 'session' }, { kind: 'terminal' }]), 'etapa, 2 sessões livres, 1 terminal');
});

test('boxText: a line per activity, a blank line, a line per experiment; one list alone has no blank line (#1201)', () => {
  const groups: OpenWorkGroup[] = [{ title: '#12 Fix login', items: ITEMS }, { title: 'hive', items: [{ kind: 'terminal' }] }];
  assert.equal(boxText({ groups, experiments: ['Skills'] }), '#12 Fix login: Dev stage, 1 free session, 2 terminals, command test\nhive: 1 terminal\n\nExperiment: Skills');
  assert.equal(boxText({ groups: [groups[1]], experiments: [] }), 'hive: 1 terminal');
  assert.equal(boxText({ groups: [], experiments: ['Skills'] }), 'Experiment: Skills');
  setLanguage('pt');
  assert.equal(boxText({ groups: [groups[1]], experiments: ['Skills'] }), 'hive: 1 terminal\n\nExperimento: Skills');
});

test('boxText shows 10 activities and 5 experiments whole, and cuts each list on its own past that (#1201)', () => {
  assert.equal(boxText({ groups: groupsOf(10), experiments: namesOf(5) }).includes('more'), false);
  const lines = boxText({ groups: groupsOf(12), experiments: namesOf(6) }).split('\n');
  assert.deepEqual(lines.slice(9), ['#10 Task: 1 free session', 'and 2 more', '', 'Experiment: E1', 'Experiment: E2', 'Experiment: E3', 'Experiment: E4', 'Experiment: E5', 'and 1 more']);
  setLanguage('pt');
  assert.equal(boxText({ groups: groupsOf(11), experiments: [] }).split('\n').at(-1), 'e mais 1');
});

test('boxText cuts a long title and a long experiment name as the menu does (#1201)', () => {
  const long = '#194 Menu bar shows whether the daemon is running, with a restart';
  assert.equal(boxText({ groups: [{ title: long, items: [{ kind: 'terminal' }] }], experiments: [long] }), '#194 Menu bar shows whether the…: 1 terminal\n\nExperiment: #194 Menu bar shows whether the…');
});

test('menuLabel: a long task label is cut at the last space within 35 characters, with an ellipsis (#243)', () => {
  assert.equal(menuLabel('#194 Menu bar shows whether the daemon is running, with a restart'), '#194 Menu bar shows whether the…');
  assert.equal(menuLabel('#12 Fix the login'), '#12 Fix the login');
  assert.equal(menuLabel(`#1 ${'x'.repeat(40)}`), `#1 ${'x'.repeat(31)}…`);
  assert.equal(menuLabel(`#1 ${'a'.repeat(31)}, b`), `#1 ${'a'.repeat(31)}…`);
  assert.equal(menuLabel(`#1 ${'a'.repeat(30)}😀 tail past the limit`), `#1 ${'a'.repeat(30)}…`);
  assert.ok(menuLabel('#194 Menu bar shows whether the daemon is running').length <= 35);
});
