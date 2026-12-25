import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGE_MAX } from '../src/log.js';
import { causeOf, failureLines, isUpdateLine } from '../src/start-failure.js';
import { splitLinks } from '../src/start-failure-view.js';

const line = (level: string, message: string): string => `2026-12-25T10:00:00.000Z ${level.padEnd(5)} ${message}`;
const text = (...lines: string[]): string => `${lines.join('\n')}\n`;
const UPDATE = 'update: No published versions on GitHub';

test('isUpdateLine reads the prefix with or without the timestamp and the level, never the word elsewhere (#1321)', () => {
  for (const found of [line('ERROR', UPDATE), line('INFO', UPDATE), `ERROR ${UPDATE}`, UPDATE]) assert.equal(isUpdateLine(found), true, found);
  for (const other of [line('ERROR', 'config: update: x'), 'an update: x', line('ERROR', 'updated: x')]) assert.equal(isUpdateLine(other), false, other);
});

test('failureLines leaves update lines out before it takes the last 20, and cuts the timestamp (#1321)', () => {
  const updates = Array.from({ length: 30 }, () => line('ERROR', UPDATE));
  assert.deepEqual(failureLines(text(line('INFO', 'boot 0.1.0'), line('ERROR', 'no'), ...updates)), ['INFO  boot 0.1.0', 'ERROR no']);
  const many = Array.from({ length: 25 }, (_, i) => line('INFO', `n${i}`));
  assert.deepEqual(failureLines(text(...many)), many.slice(5).map((l) => l.slice(25)));
  assert.deepEqual(failureLines(''), []);
});

test('failureLines drops the stderr copy of a logged message, keeps a stack and strips control characters (#1321)', () => {
  const long = 'x'.repeat(MESSAGE_MAX + 50);
  assert.deepEqual(failureLines(text('it failed', line('ERROR', 'it failed'), long, line('ERROR', long.slice(0, MESSAGE_MAX)))), ['ERROR it failed', `ERROR ${long.slice(0, MESSAGE_MAX)}`]);
  assert.deepEqual(failureLines('TypeError: no\r\n    at run (run.js:1:1)\n\u001b[31mred\n'), ['TypeError: no', '    at run (run.js:1:1)', '[31mred']);
});

test('causeOf: a timeout, a coded reason, a message with none, and nothing at all (#1321)', () => {
  const reason = { kind: 'start', key: 'start.problem.gitMissing' } as const;
  assert.deepEqual(causeOf({ outcome: 'timeout' }), { kind: 'timeout' });
  assert.deepEqual(causeOf({ outcome: 'exited', failure: { message: 'm', reason } }), { kind: 'reason', reason });
  const spoofed = { kind: 'start', key: 'start.problem.configNotJson', values: { detail: 'a\u202eb\u001b' } } as const;
  assert.deepEqual(causeOf({ outcome: 'exited', failure: { message: 'm', reason: spoofed } }), { kind: 'reason', reason: { ...spoofed, values: { detail: 'ab' } } });
  assert.deepEqual(causeOf({ outcome: 'notSpawned', failure: { message: 'EACCES\u001b' } }), { kind: 'uncoded', message: 'EACCES' });
  assert.deepEqual(causeOf({ outcome: 'exited' }), { kind: 'silent' });
  assert.deepEqual(causeOf({ outcome: 'exited', failure: { message: '' } }), { kind: 'silent' });
});

test('splitLinks: http and https only, trailing punctuation as text, the label without its scheme (#1321)', () => {
  assert.deepEqual(splitLinks('see https://gitforwindows.org · again.'), [{ text: 'see ' }, { text: 'gitforwindows.org', href: 'https://gitforwindows.org' }, { text: ' · again.' }]);
  assert.deepEqual(splitLinks('(http://a.co/b?c=1).'), [{ text: '(' }, { text: 'a.co/b?c=1', href: 'http://a.co/b?c=1' }, { text: ').' }]);
  for (const plain of ['no link', 'file:///etc/passwd', 'javascript:alert(1)', 'https://']) assert.deepEqual(splitLinks(plain), [{ text: plain }]);
  assert.deepEqual(splitLinks(''), []);
});
