import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/ui/i18n.js';
import { causeLine } from '../src/ui/lib/start-failure-text.js';

test('causeLine: the reason in the viewer\'s language, a message with no code as it came, else the window\'s sentence (#1321)', (t) => {
  t.after(() => setLanguage('en'));
  setLanguage('pt');
  assert.equal(causeLine({ kind: 'reason', reason: { kind: 'config', key: 'config.problem.absolutePath', values: { field: 'x' } } }), '"x" precisa ser um caminho absoluto');
  assert.equal(causeLine({ kind: 'uncoded', message: 'EACCES' }), 'EACCES');
  assert.match(causeLine({ kind: 'timeout' }), /^o Hive não respondeu em 30 segundos/);
  assert.match(causeLine({ kind: 'silent' }), /^o Hive fechou antes de terminar de abrir/);
});
