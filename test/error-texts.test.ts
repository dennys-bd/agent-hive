import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type ErrorTextKey, errorTextsEn, errorTextsPt, fill } from '../src/ui/error-texts.js';
import { MESSAGES } from '../src/ui/i18n.js';

const placeholders = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))].sort();

test('every {placeholder} of an English error text is in the Portuguese one, and the other way round (#1321)', () => {
  for (const key of Object.keys(errorTextsEn) as ErrorTextKey[]) assert.deepEqual(placeholders(errorTextsPt[key]), placeholders(errorTextsEn[key]), key);
});

test('the error texts are messages of the UI too, so its parity and glossary sweeps read them (#1321)', () => {
  for (const key of Object.keys(errorTextsEn) as ErrorTextKey[]) {
    assert.equal(MESSAGES.en[key], errorTextsEn[key], key);
    assert.equal(MESSAGES.pt[key], errorTextsPt[key], key);
  }
});

test('fill replaces own names once, keeps an unknown placeholder and never reads a value again (#1321)', () => {
  assert.equal(fill('{a} and {b}', { a: '{b}', b: 2 }), '{b} and 2');
  assert.equal(fill('{id} or {toString}', {}), '{id} or {toString}');
  assert.equal(fill('{id}'), '{id}');
});
