import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runRequest } from '../src/run-request.js';
import type { Command } from '../src/types.js';

const COMMANDS: Command[] = [
  { name: 'test', impls: [{ workspace: 'hive', command: 'pnpm test' }], menu: true, env: {} },
  { name: 'hidden', impls: [{ workspace: null, command: 'true' }], menu: false, env: {} },
];
const asked = (body: unknown) => runRequest(body, COMMANDS, 'hive', 'en');
const BODY = { status: 400, message: 'send a command or a non-empty line, not both' };
const CONTROL = { status: 400, message: 'the line has a control character' };
const UNKNOWN = { status: 400, message: 'comando desconhecido' };

test('a body asks for a command of the menu or for a line, which is trimmed and may hold a tab (#972)', () => {
  assert.deepEqual(asked({ command: 'test', size: { cols: 80, rows: 24 } }), { command: 'test' });
  assert.deepEqual(asked({ line: '  printf "a\tb"  ' }), { line: 'printf "a\tb"' });
});

test('both keys, a blank line and a line that is no string are refused; so is a command the menu does not have, or no key at all (#972)', () => {
  for (const body of [{ command: 'test', line: 'ls' }, { line: '' }, { line: ' \t ' }, { line: 7 }, { line: null }]) assert.deepEqual(asked(body), BODY, JSON.stringify(body));
  for (const body of [undefined, {}, { command: 'nope' }, { command: 'hidden' }, { command: 7 }]) assert.deepEqual(asked(body), UNKNOWN, JSON.stringify(body));
});

test('a control character is refused wherever it is, before the trim could drop it (#972)', () => {
  for (const line of ['ls\nrm x', '\nls', 'ls\n', 'ls\r', 'ls \u001b[2J', 'ls\u007f', '\n']) assert.deepEqual(asked({ line }), CONTROL, JSON.stringify(line));
  assert.deepEqual(runRequest({ line: 'ls\n' }, COMMANDS, 'hive', 'pt'), { status: 400, message: 'a linha tem um caractere de controle' });
});
