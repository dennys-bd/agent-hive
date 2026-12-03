import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerServerRequest, configurationOf, eslintSettings } from '../src/lsp-answers.js';
import { fileUri } from '../src/lsp-uri.js';

test('eslintSettings: validate on, run on type, the root as working directory and workspace folder (#782)', () => {
  const settings = eslintSettings('/w/repo');
  assert.deepEqual([settings.validate, settings.run, settings.workingDirectory, settings.workspaceFolder], ['on', 'onType', { directory: '/w/repo' }, { uri: fileUri('/w/repo'), name: 'repo' }]);
});

test('configurationOf: eslint gets its settings, every other checker none (F5F62API-1)', () => {
  assert.deepEqual(configurationOf('eslint', '/w/repo'), eslintSettings('/w/repo'));
  for (const id of ['biome', 'oxlint', 'ruff', 'tflint']) assert.equal(configurationOf(id, '/w/repo'), undefined, id);
});

test('answerServerRequest answers what the host always answered: configuration per item, null for registrations and progress, the root as folder, no edit, method not found otherwise (#780)', () => {
  assert.deepEqual(answerServerRequest(1, 'workspace/configuration', { items: [{}, {}] }, '/w/r', { a: 1 }), { id: 1, result: [{ a: 1 }, { a: 1 }] });
  assert.deepEqual(answerServerRequest(2, 'workspace/configuration', { items: [{}] }, '/w/r'), { id: 2, result: [null] });
  for (const method of ['client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create', 'window/showMessageRequest']) {
    assert.deepEqual(answerServerRequest('s', method, {}, '/w/r'), { id: 's', result: null }, method);
  }
  assert.deepEqual(answerServerRequest(3, 'workspace/workspaceFolders', null, '/w/r'), { id: 3, result: [{ uri: fileUri('/w/r'), name: 'r' }] });
  assert.deepEqual(answerServerRequest(4, 'workspace/applyEdit', {}, '/w/r'), { id: 4, result: { applied: false } });
  assert.deepEqual(answerServerRequest(5, 'x/y', {}, '/w/r'), { id: 5, error: { code: -32601, message: 'x/y is not handled by the Hive' } });
});
