import { expect, test } from 'vitest';
// biome-ignore lint/suspicious/noShadowRestrictedNames: valueOf is the module's interface (#1253)
import { instantOf, partsOf, shownOf, valueOf } from '@/lib/field-datetime';

// The machine's own timezone, whatever it is (CI runs in UTC): each expectation is built from a local Date of that same date
const RULES = { isTimeOptional: true, isRequired: false, isHalfTyped: false };
const local = (month: number, day: number, hour: number, minute: number): Date => new Date(2026, month - 1, day, hour, minute);
const offsetOf = (at: Date): string => {
  const minutes = -at.getTimezoneOffset();
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};

test('a value reads as the two inputs: a day alone, an instant in local time (#1253)', () => {
  expect(partsOf('2026-12-25')).toEqual({ date: '2026-12-25', time: '' });
  expect(partsOf(local(3, 9, 11, 30).toISOString())).toEqual({ date: '2026-03-09', time: '11:30' });
  expect(partsOf(null)).toEqual({ date: '', time: '' });
  expect(partsOf('soon')).toEqual({ date: '', time: '' });
  expect(shownOf(local(3, 9, 11, 30).toISOString())).toBe('2026-03-09 11:30');
  expect(shownOf('2026-12-25')).toBe('2026-12-25');
  expect(shownOf(null)).toBe('');
});

test('the inputs write with the offset of their own date, in winter and in summer (#1253)', () => {
  for (const at of [local(1, 15, 10, 0), local(7, 15, 10, 0)]) {
    const date = `2026-${String(at.getMonth() + 1).padStart(2, '0')}-15`;
    expect(instantOf(date, '10:00')).toBe(`${date}T10:00:00${offsetOf(at)}`);
    expect(Date.parse(instantOf(date, '10:00'))).toBe(at.getTime());
  }
});

test('what is incomplete writes nothing (#1253)', () => {
  expect(valueOf({ date: '2026-12-25', time: '' }, RULES)).toEqual({ value: '2026-12-25' });
  expect(valueOf({ date: '2026-12-25', time: '' }, { ...RULES, isTimeOptional: false })).toEqual({ missing: 'needsTime' });
  expect(valueOf({ date: '', time: '10:00' }, RULES)).toEqual({ missing: 'needsDate' });
  expect(valueOf({ date: '', time: '' }, RULES)).toEqual({ value: null });
  expect(valueOf({ date: '', time: '' }, { ...RULES, isRequired: true })).toEqual({ missing: 'needsDate' });
  expect(valueOf({ date: '2026-12-25', time: '' }, { ...RULES, isHalfTyped: true })).toEqual({ missing: 'needsTime' });
  expect(valueOf({ date: '2026-12-25', time: '10:00' }, RULES)).toEqual({ value: instantOf('2026-12-25', '10:00') });
});
