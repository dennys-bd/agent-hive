import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customBody, customRead, dateValue, kindOf, msOfDay, peopleDiff, zoneOf } from '../../src/sources/clickup-field-kinds.js';

const MEMBERS = [{ id: '1', name: 'Ana Lima' }, { id: '2', name: 'Bia Reis' }, { id: '3', name: 'Bia Reis' }];
const SP = 'America/Sao_Paulo';
const custom = (type: string, value: unknown, extra: Record<string, unknown> = {}) => ({ id: 'f-1', name: 'F', type, type_config: {}, value, ...extra });
const readOf = (json: Record<string, unknown>) => {
  const read = customRead(json, SP, MEMBERS);
  if (read === undefined) throw new Error('no read');
  return read;
};
const SIZES = { type_config: { options: [{ id: 'o-s', name: 'S', orderindex: 0 }, { id: 'o-m', name: 'M', orderindex: 1 }] } };
const AREAS = { type_config: { options: [{ id: 'l-ui', label: 'UI' }, { id: 'l-api', label: 'API' }] } };

test('each ClickUp type has its kind; an unknown one is other', () => {
  const kinds = ['short_text', 'url', 'email', 'phone', 'text', 'number', 'currency', 'date', 'drop_down', 'labels', 'checkbox', 'users', 'emoji', 'constructor'].map(kindOf);
  assert.deepEqual(kinds, ['text', 'text', 'text', 'text', 'longText', 'number', 'number', 'datetime', 'singleSelect', 'multiSelect', 'singleSelect', 'users', 'other', 'other']);
});

test('a custom field reads as the panel shows it (#1253)', () => {
  assert.deepEqual(readOf(custom('text', 'one\ntwo')).field, { name: 'F', type: 'longText', value: 'one\ntwo' });
  assert.deepEqual(readOf(custom('number', '3')).field.value, 3);
  assert.deepEqual(readOf(custom('drop_down', 1, SIZES)).field, { name: 'F', type: 'singleSelect', value: 'M', options: ['S', 'M'] });
  assert.deepEqual(readOf(custom('drop_down', 'o-s', SIZES)).field.value, 'S', 'by id too');
  assert.deepEqual(readOf(custom('labels', ['l-api', 'gone'], AREAS)).field, { name: 'F', type: 'multiSelect', value: ['API'], options: ['UI', 'API'] });
  assert.deepEqual(readOf(custom('checkbox', undefined)).field, { name: 'F', type: 'singleSelect', value: 'false', options: ['true', 'false'], isRequired: true });
  assert.deepEqual(readOf(custom('checkbox', 'true')).field.value, 'true');
  assert.deepEqual(readOf(custom('users', [{ id: 1, username: 'Ana Lima' }])).field, { name: 'F', type: 'users', value: ['Ana Lima'], options: ['Ana Lima', 'Bia Reis'] });
  assert.deepEqual(readOf(custom('date', String(Date.UTC(2026, 11, 25, 7)))).field, { name: 'F', type: 'datetime', value: '2026-12-25', isTimeOptional: true });
  assert.deepEqual(readOf(custom('short_text', 'x', { required: true })).field, { name: 'F', type: 'text', value: 'x', isRequired: true });
  assert.equal(customRead({ name: 'F', type: 'text' }, SP, MEMBERS), undefined, 'no id');
});

test('a type the panel does not write is read-only text, of any shape, never a throw (#1253)', () => {
  const shown = (value: unknown, type = 'emoji') => readOf(custom(type, value)).field;
  assert.deepEqual(shown(4), { name: 'F', type: 'other', value: '4', readOnly: true });
  assert.equal(shown({ percent_complete: 40 }, 'automatic_progress').value, '40%');
  assert.equal(shown({ location: { lat: 1 }, formatted_address: 'Gold Coast' }, 'location').value, 'Gold Coast');
  assert.equal(shown([{ name: 'Task one' }, { name: 'Task two' }], 'tasks').value, 'Task one, Task two');
  assert.equal(shown({ odd: true }, 'rollup').value, 'rollup');
  assert.equal(shown(undefined).value, null);
  assert.deepEqual(customRead(custom('users', []), SP, undefined)?.field.readOnly, true, 'members refused: read-only');
});

test('a custom date at 04:00:00.000 in the user\'s timezone is a day; any other time an instant (#1253)', () => {
  const cases: [string, number][] = [['America/Sao_Paulo', Date.UTC(2026, 11, 25, 7)], ['Asia/Kolkata', Date.UTC(2026, 11, 24, 22, 30)], ['Pacific/Auckland', Date.UTC(2026, 11, 24, 15)]];
  for (const [zone, ms] of cases) {
    assert.equal(dateValue(ms, zone), '2026-12-25', zone);
    assert.equal(dateValue(ms + 1000, zone), new Date(ms + 1000).toISOString(), `${zone}, a second later`);
  }
  // New York changes its clocks on 2026-03-08: 04:00 is UTC-5 before and UTC-4 after
  assert.equal(dateValue(Date.UTC(2026, 2, 7, 9), 'America/New_York'), '2026-03-07');
  assert.equal(dateValue(Date.UTC(2026, 2, 9, 8), 'America/New_York'), '2026-03-09');
  assert.equal(dateValue(Date.UTC(2026, 11, 25, 7), SP, true), '2026-12-25T07:00:00.000Z', 'a due date with a time');
  assert.equal(dateValue(Date.UTC(2026, 11, 25, 18), SP, false), '2026-12-25', 'a due date without one');
});

test('a day written at noon reads back as the same day once ClickUp moves it to 04:00 (#1253)', () => {
  for (const zone of ['America/Sao_Paulo', 'Asia/Kolkata', 'Pacific/Auckland', 'America/New_York']) {
    for (const day of ['2026-12-25', '2026-03-08', '2026-03-09']) {
      const sent = msOfDay(day, zone);
      assert.equal(dateValue(sent, zone, false), day, `${zone} ${day}`);
    }
  }
  assert.equal(msOfDay('2026-12-25', SP), Date.UTC(2026, 11, 25, 15));
});

test('a timezone Intl refuses falls back to the machine\'s', () => {
  assert.equal(zoneOf('America/Recife'), 'America/Recife');
  assert.equal(zoneOf('Mars/Olympus'), Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(zoneOf(undefined), Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test('each kind writes its body; null and [] clear (#1253)', () => {
  assert.deepEqual(customBody(readOf(custom('drop_down', 0, SIZES)), 'M', SP), { value: 'o-m' });
  assert.deepEqual(customBody(readOf(custom('labels', [], AREAS)), ['UI', 'API'], SP), { value: ['l-ui', 'l-api'] });
  assert.deepEqual(customBody(readOf(custom('checkbox', undefined)), 'true', SP), { value: true });
  assert.deepEqual(customBody(readOf(custom('checkbox', 'true')), 'false', SP), { value: false });
  const people = customRead(custom('users', [{ id: 1, username: 'Ana Lima' }]), SP, MEMBERS.slice(0, 2)); // one Bia Reis
  assert.ok(people);
  assert.deepEqual(customBody(people, ['Bia Reis'], SP), { value: { add: [2], rem: [1] } });
  assert.deepEqual(customBody(readOf(custom('date', null)), '2026-12-26', SP), { value: Date.UTC(2026, 11, 26, 15), value_options: { time: false } });
  assert.deepEqual(customBody(readOf(custom('date', null)), '2026-12-26T10:30:00.000Z', SP), { value: Date.UTC(2026, 11, 26, 10, 30), value_options: { time: true } });
  assert.deepEqual(customBody(readOf(custom('number', 3)), 5, SP), { value: 5 });
  assert.deepEqual(customBody(readOf(custom('text', 'x')), 'y', SP), { value: 'y' });
  assert.equal(customBody(readOf(custom('text', 'x')), null, SP), null);
  assert.equal(customBody(readOf(custom('labels', ['l-ui'], AREAS)), [], SP), null);
  assert.throws(() => customBody(readOf(custom('drop_down', 0, SIZES)), 'XL', SP), { message: '"F" takes one of its options' });
});

test('people are added by a member\'s id and removed by their own; a shared name is refused (#1253)', () => {
  const members = MEMBERS.map((m) => ({ id: m.id, label: m.name }));
  assert.deepEqual(peopleDiff(members, [{ id: '1', label: 'Ana Lima' }], []), { add: [], rem: [1] });
  assert.deepEqual(peopleDiff(members.slice(0, 2), [{ id: '1', label: 'Ana Lima' }], ['Ana Lima', 'Bia Reis']), { add: [2], rem: [] });
  assert.throws(() => peopleDiff(members, [], ['Bia Reis']), { message: '"Bia Reis" names more than one person' });
  assert.throws(() => peopleDiff(members, [], ['Caio']), { message: '"Caio" cannot be assigned' });
});
