import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMux, fullSync, MUX_INIT_ID, MUX_SHUTDOWN_ID, type MuxSecondary, mergeDiagnostics, secondaryInit } from '../src/lsp-mux.js';

type Sent = Record<string, unknown>;
function harness(secondaries: MuxSecondary[] = [{ id: 'eslint', configuration: { validate: 'on' } }, { id: 'biome' }], initTimeoutMs?: number) {
  const sent: [number, Sent][] = [];
  const client: Sent[] = [];
  const logs: string[] = [];
  const kills: number[] = [];
  let ends = 0;
  const mux = createMux({ root: '/w', secondaries, send: (i, m) => { sent.push([i, m as Sent]); }, toClient: (m) => { client.push(m as Sent); },
    log: (line) => { logs.push(line); }, end: () => { ends += 1; }, kill: (i) => { kills.push(i); }, initTimeoutMs });
  return { mux, client, logs, kills, ends: () => ends, to: (i: number) => sent.filter(([j]) => j === i).map(([, m]) => m) };
}
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: 9, rootUri: 'file:///w', capabilities: { textDocument: { diagnostic: {} } } } };
const OPEN = { jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri: 'file:///w/a.ts', text: 'x' } } };
function ready(h: ReturnType<typeof harness>, ...secondaries: number[]): void {
  h.mux.fromClient(INIT);
  h.mux.fromProcess(0, { jsonrpc: '2.0', id: 1, result: { capabilities: { textDocumentSync: 2 } } });
  h.mux.fromClient({ jsonrpc: '2.0', method: 'initialized', params: {} });
  for (const i of secondaries) h.mux.fromProcess(i, { jsonrpc: '2.0', id: MUX_INIT_ID, result: { capabilities: {} } });
}

test('a request goes to the primary only and its answer back unchanged (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  const hover = { jsonrpc: '2.0', id: 5, method: 'textDocument/hover', params: {} };
  h.mux.fromClient(hover);
  assert.deepEqual([h.to(0).at(-1), h.to(1).some((m) => m.id === 5), h.to(2).some((m) => m.id === 5)], [hover, false, false]);
  h.mux.fromProcess(0, { jsonrpc: '2.0', id: 5, result: { contents: 'T' } });
  assert.deepEqual(h.client.at(-1), { jsonrpc: '2.0', id: 5, result: { contents: 'T' } });
});

test('initialize: the primary gets the client\'s, each secondary the mux\'s own and then initialized; the client gets the primary\'s result in Full sync (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1);
  assert.deepEqual(h.to(0)[0], INIT);
  assert.deepEqual(h.client[0], { jsonrpc: '2.0', id: 1, result: { capabilities: { textDocumentSync: { openClose: true, change: 1, save: true } } } });
  assert.deepEqual(h.to(1).map((m) => m.method), ['initialize', 'initialized']);
  assert.deepEqual(h.to(1)[0], { id: MUX_INIT_ID, method: 'initialize', params: { processId: 9, rootUri: 'file:///w', capabilities: { textDocument: {} } } });
  assert.equal(h.to(0).filter((m) => m.method === 'initialized').length, 1, 'the client\'s initialized reaches the primary once');
});

test('document notifications reach every process; a secondary still initializing gets them after its initialized, in order; other notifications are the primary\'s (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1);
  h.mux.fromClient(OPEN);
  h.mux.fromClient({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: 5 } });
  assert.deepEqual([h.to(0).at(-1)?.method, h.to(1).at(-1)?.method], ['$/cancelRequest', 'textDocument/didOpen']);
  assert.deepEqual(h.to(2).map((m) => m.method), ['initialize'], 'queued');
  h.mux.fromProcess(2, { jsonrpc: '2.0', id: MUX_INIT_ID, result: { capabilities: {} } });
  assert.deepEqual(h.to(2).map((m) => m.method), ['initialize', 'initialized', 'textDocument/didOpen']);
});

test('shutdown goes to the primary with the client\'s id and to each secondary with the mux\'s, whose answers stay in the mux; exit goes to all (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  h.mux.fromClient({ jsonrpc: '2.0', id: 9, method: 'shutdown' });
  assert.deepEqual([h.to(0).at(-1)?.id, h.to(1).at(-1)?.id, h.to(2).at(-1)?.id], [9, MUX_SHUTDOWN_ID, MUX_SHUTDOWN_ID]);
  const before = h.client.length;
  h.mux.fromProcess(1, { jsonrpc: '2.0', id: MUX_SHUTDOWN_ID, result: null });
  assert.equal(h.client.length, before);
  h.mux.fromClient({ jsonrpc: '2.0', method: 'exit' });
  for (const i of [0, 1, 2]) assert.equal(h.to(i).at(-1)?.method, 'exit', String(i));
});

test('the primary gone ends the mux, once (F5F62API-1)', () => {
  const h = harness();
  h.mux.gone(0);
  h.mux.gone(0);
  assert.equal(h.ends(), 1);
});

const publish = (uri: string, diagnostics: unknown[], version?: number) =>
  ({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, ...(version === undefined ? {} : { version }), diagnostics } });
const lastPublish = (h: ReturnType<typeof harness>) => h.client.filter((m) => m.method === 'textDocument/publishDiagnostics').at(-1)?.params;
const A = 'file:///w/a.ts';

test('every push publishes the uri\'s merged list: the primary\'s first, then each checker in manifest order with its source, the primary\'s version (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  h.mux.fromProcess(2, publish(A, [{ message: 'b', source: 'biome' }]));
  assert.deepEqual(lastPublish(h), { uri: A, diagnostics: [{ message: 'b', source: 'biome' }] }, 'no primary version yet');
  h.mux.fromProcess(0, publish(A, [{ message: 'p', source: 'ts' }], 3));
  h.mux.fromProcess(1, publish(A, [{ message: 'e' }]));
  assert.deepEqual(lastPublish(h), { uri: A, version: 3, diagnostics: [{ message: 'p', source: 'ts' }, { message: 'e', source: 'eslint' }, { message: 'b', source: 'biome' }] });
  h.mux.fromProcess(1, publish(A, []));
  assert.deepEqual(lastPublish(h), { uri: A, version: 3, diagnostics: [{ message: 'p', source: 'ts' }, { message: 'b', source: 'biome' }] }, 'the latest list replaces');
});

test('a secondary\'s requests are the mux\'s to answer: eslint its configuration, another null, registrations null; its other notifications are dropped (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  const before = h.client.length;
  h.mux.fromProcess(1, { jsonrpc: '2.0', id: 's1', method: 'workspace/configuration', params: { items: [{}, {}] } });
  h.mux.fromProcess(2, { jsonrpc: '2.0', id: 's2', method: 'workspace/configuration', params: { items: [{}] } });
  h.mux.fromProcess(2, { jsonrpc: '2.0', id: 's3', method: 'client/registerCapability', params: {} });
  h.mux.fromProcess(1, { jsonrpc: '2.0', method: 'window/logMessage', params: { type: 3, message: 'hi' } });
  assert.deepEqual(h.to(1).at(-1), { id: 's1', result: [{ validate: 'on' }, { validate: 'on' }] });
  assert.deepEqual(h.to(2).slice(-2), [{ id: 's2', result: [null] }, { id: 's3', result: null }]);
  assert.equal(h.client.length, before, 'the client never sees a checker\'s request or log');
});

test('the primary\'s requests and notifications pass through to the client unchanged (F5F62API-1)', () => {
  const h = harness();
  ready(h);
  const ask = { jsonrpc: '2.0', id: 7, method: 'workspace/configuration', params: { items: [{}] } };
  h.mux.fromProcess(0, ask);
  h.mux.fromProcess(0, { jsonrpc: '2.0', method: 'window/logMessage', params: {} });
  assert.deepEqual(h.client.slice(-2), [ask, { jsonrpc: '2.0', method: 'window/logMessage', params: {} }]);
});

test('a secondary gone is dropped: its diagnostics cleared with a fresh publish per uri, one log line, nothing sent to it again (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  h.mux.fromProcess(0, publish(A, [{ message: 'p', source: 'ts' }]));
  h.mux.fromProcess(1, publish(A, [{ message: 'e' }]));
  const sentBefore = h.to(1).length;
  h.mux.gone(1);
  h.mux.gone(1);
  assert.deepEqual(lastPublish(h), { uri: A, diagnostics: [{ message: 'p', source: 'ts' }] });
  assert.deepEqual(h.logs, ['eslint stopped: its diagnostics are cleared']);
  h.mux.fromClient(OPEN);
  assert.equal(h.to(1).length, sentBefore);
  assert.equal(h.ends(), 0, 'a checker never ends the mux');
});

test('a secondary that refuses initialize is told to exit and dropped (F5F62API-1)', () => {
  const h = harness();
  ready(h);
  h.mux.fromProcess(1, { jsonrpc: '2.0', id: MUX_INIT_ID, error: { code: -1, message: 'no' } });
  assert.equal(h.to(1).at(-1)?.method, 'exit');
  assert.deepEqual(h.kills, [1], 'a hung server ignores exit: the process is killed too');
  assert.deepEqual(h.logs, ['eslint refused initialize: dropped']);
  h.mux.fromClient(OPEN);
  assert.equal(h.to(1).at(-1)?.method, 'exit');
});

test('didClose forgets the uri: a reopen shows no stale checker findings, and the primary\'s version is gone (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  h.mux.fromProcess(0, publish(A, [{ message: 'p', source: 'ts' }], 3));
  h.mux.fromProcess(1, publish(A, [{ message: 'e' }]));
  h.mux.fromClient({ jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri: A } } });
  assert.equal(h.to(1).at(-1)?.method, 'textDocument/didClose', 'still forwarded');
  h.mux.fromClient(OPEN);
  h.mux.fromProcess(0, publish(A, [{ message: 'q', source: 'ts' }]));
  assert.deepEqual(lastPublish(h), { uri: A, diagnostics: [{ message: 'q', source: 'ts' }] });
});

test('the initialize id is cleared once its result is rewritten: a later response with the same id passes unchanged (F5F62API-1)', () => {
  const h = harness();
  ready(h);
  h.mux.fromProcess(0, { jsonrpc: '2.0', id: 1, result: { capabilities: { textDocumentSync: 2 } } });
  assert.deepEqual(h.client.at(-1), { jsonrpc: '2.0', id: 1, result: { capabilities: { textDocumentSync: 2 } } });
});

test('a secondary that never answers initialize is dropped after the timeout, through the refused path; one that answers in time is kept (F5F62API-1)', async () => {
  const h = harness([{ id: 'eslint' }, { id: 'biome' }], 20);
  ready(h, 2);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(h.logs, ['eslint refused initialize: dropped']);
  assert.equal(h.to(1).at(-1)?.method, 'exit');
  h.mux.fromClient(OPEN);
  assert.equal(h.to(2).at(-1)?.method, 'textDocument/didOpen');
  assert.equal(h.to(1).at(-1)?.method, 'exit', 'nothing queued for the dropped one');
});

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

test('a secondary already dropped is ignored: a late initialize answer does not make it ready and its publishes are not recorded (F5F62API-1)', async () => {
  const h = harness([{ id: 'eslint' }, { id: 'biome' }], 20);
  ready(h, 2);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const sentBefore = h.to(1).length;
  const clientBefore = h.client.length;
  h.mux.fromProcess(1, { jsonrpc: '2.0', id: MUX_INIT_ID, result: { capabilities: {} } });
  h.mux.fromProcess(1, publish(A, [{ message: 'late' }]));
  assert.equal(h.to(1).length, sentBefore, 'no initialized for a dropped one');
  assert.equal(h.client.length, clientBefore, 'its late publish never reaches the client');
  assert.deepEqual(h.kills, [1]);
});

test('didClose: a checker\'s trailing publish for the closed uri is ignored and keeps no row; a reopen publishes again (F5F62API-1)', () => {
  const h = harness();
  ready(h, 1, 2);
  h.mux.fromProcess(1, publish(A, [{ message: 'e' }]));
  h.mux.fromClient({ jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri: A } } });
  const before = h.client.length;
  h.mux.fromProcess(1, publish(A, [{ message: 'late' }]));
  h.mux.fromProcess(0, publish(A, [{ message: 'late', source: 'ts' }], 4));
  assert.equal(h.client.length, before, 'nothing published for a closed uri');
  h.mux.gone(2);
  h.mux.gone(1);
  assert.equal(h.client.length, before, 'and no row was kept for a drop to republish');
  h.mux.fromClient(OPEN);
  h.mux.fromProcess(0, publish(A, [{ message: 'again', source: 'ts' }]));
  assert.deepEqual(lastPublish(h), { uri: A, diagnostics: [{ message: 'again', source: 'ts' }] });
});
