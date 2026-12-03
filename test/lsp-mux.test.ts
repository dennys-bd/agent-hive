import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullSync, mergeDiagnostics, secondaryInit } from '../src/lsp-mux.js';

test('fullSync forces Full sync on the primary\'s initialize result, keeping its other capabilities and a save that asks for text (F5F62API-1)', () => {
  assert.deepEqual(fullSync({ capabilities: { textDocumentSync: 2, hoverProvider: true }, serverInfo: { name: 'ts' } }),
    { capabilities: { textDocumentSync: { openClose: true, change: 1, save: true }, hoverProvider: true }, serverInfo: { name: 'ts' } });
  assert.deepEqual((fullSync({ capabilities: { textDocumentSync: { change: 2, save: { includeText: true } } } }) as { capabilities: unknown }).capabilities,
    { textDocumentSync: { openClose: true, change: 1, save: { includeText: true } } });
  assert.equal(fullSync(null), null, 'no result: unchanged');
});

test('secondaryInit keeps the client\'s root and folders, drops pull diagnostics and the primary\'s own options (F5F62API-1)', () => {
  const params = { processId: 9, rootUri: 'file:///w', workspaceFolders: [{ uri: 'file:///w', name: 'w' }], initializationOptions: { ts: 1 },
    capabilities: { textDocument: { diagnostic: { dynamicRegistration: false }, hover: {} }, workspace: { configuration: true } } };
  assert.deepEqual(secondaryInit(params), { processId: 9, rootUri: 'file:///w', workspaceFolders: [{ uri: 'file:///w', name: 'w' }],
    capabilities: { textDocument: { hover: {} }, workspace: { configuration: true } } });
  assert.deepEqual(secondaryInit(undefined), { capabilities: { textDocument: {} } });
});

test('mergeDiagnostics: the primary\'s list, then each checker\'s in manifest order; a checker\'s empty source becomes its id, the primary\'s is left alone (F5F62API-1)', () => {
  const d = (message: string, source?: string) => ({ message, ...(source === undefined ? {} : { source }) });
  assert.deepEqual(mergeDiagnostics([[d('p')], [d('e', '')], undefined, [d('b', 'biome-x')]], ['eslint', 'oxlint', 'biome']),
    [d('p'), d('e', 'eslint'), d('b', 'biome-x')]);
});
