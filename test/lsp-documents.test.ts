import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, closeAllOf, type Docs, type ServerNote, syncDocument } from '../src/lsp-documents.js';

const URI = 'file:///w/a.ts';
const OTHER = 'file:///w/b.ts';
const open = (text: string, uri = URI) => ({ textDocument: { uri, languageId: 'typescript', version: 7, text } });
const change = (contentChanges: unknown[]) => ({ textDocument: { uri: URI, version: 99 }, contentChanges });
const close = (uri = URI) => ({ textDocument: { uri } });
const textOf = (n: ServerNote) => (n.params as { contentChanges: { text: string }[] }).contentChanges[0].text;
const versionOf = (n: ServerNote) => (n.params as { textDocument: { version: number } }).textDocument.version;

// Runs [client, method, params] steps and returns the state and every note the server got
function run(steps: readonly [string, string, unknown][]): { docs: Docs<string>; out: ServerNote[] } {
  let docs: Docs<string> = new Map();
  const out: ServerNote[] = [];
  for (const [client, method, params] of steps) {
    const synced = syncDocument(docs, client, method, params);
    docs = synced.docs;
    out.push(...synced.out);
  }
  return { docs, out };
}

test('the first didOpen reaches the server with the host\'s version; a second client\'s didOpen of the same URI sends nothing (F5F62API-2)', () => {
  const a = syncDocument(new Map(), 'page', 'textDocument/didOpen', open('x'));
  assert.deepEqual(a.out, [{ method: 'textDocument/didOpen', params: { textDocument: { uri: URI, languageId: 'typescript', version: 1, text: 'x' } } }]);
  assert.deepEqual(syncDocument(a.docs, 'worker', 'textDocument/didOpen', open('y')).out, []);
});

test('a change from either client becomes a full-text didChange with the host\'s next version', () => {
  const { out } = run([
    ['page', 'textDocument/didOpen', open('p')],
    ['worker', 'textDocument/didOpen', open('p')],
    ['worker', 'textDocument/didChange', change([{ text: 'w' }])],
    ['page', 'textDocument/didChange', change([{ text: 'p2' }])],
  ]);
  assert.deepEqual(out.slice(1).map((n) => [n.method, versionOf(n), textOf(n)]), [['textDocument/didChange', 2, 'w'], ['textDocument/didChange', 3, 'p2']]);
});

test('an incremental change applies to the sending client\'s own text', () => {
  const range = { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } }, text: 'Z' };
  const { out } = run([
    ['page', 'textDocument/didOpen', open('abc')],
    ['worker', 'textDocument/didOpen', open('xyz')],
    ['worker', 'textDocument/didChange', change([range])],
  ]);
  assert.equal(textOf(out[1]), 'xZz');
});

test('incremental changes apply across lines, with CRLF, past a line\'s end and with UTF-16 surrogate pairs', () => {
  const range = (sl: number, sc: number, el: number, ec: number, text: string) => ({ range: { start: { line: sl, character: sc }, end: { line: el, character: ec } }, text });
  assert.equal(applyChanges('one\ntwo\nthree', [range(0, 1, 2, 2, 'X')]), 'oXree');
  assert.equal(applyChanges('a\r\nb', [range(1, 0, 1, 0, 'Z')]), 'a\r\nZb');
  assert.equal(applyChanges('ab\ncd', [range(0, 10, 1, 0, '')]), 'abcd');
  assert.equal(applyChanges('a😀b', [range(0, 3, 0, 4, 'X')]), 'a😀X'); // 😀 is two code units
  assert.equal(applyChanges('a', [{ text: 'full' }, range(0, 4, 0, 4, '!')]), 'full!');
  assert.equal(applyChanges('a', [{ range: 'bad', text: 1 }]), undefined);
  assert.equal(applyChanges('a', 'not a list'), undefined);
  assert.equal(applyChanges('a', [null]), undefined);
  assert.equal(applyChanges('a', [range(5, 0, 9, 0, 'Q')]), 'aQ', 'a line past the end is the end');
});

test('a range whose end precedes its start is an insertion at the start, never a duplication of text', () => {
  const inverted = { range: { start: { line: 0, character: 3 }, end: { line: 0, character: 1 } }, text: 'X' };
  assert.equal(applyChanges('abcdef', [inverted]), 'abcXdef');
});

test('the last writer\'s didClose with another client open sends the other\'s text, not a didClose', () => {
  const { out } = run([
    ['page', 'textDocument/didOpen', open('p')],
    ['worker', 'textDocument/didOpen', open('p')],
    ['worker', 'textDocument/didChange', change([{ text: 'w' }])],
    ['worker', 'textDocument/didClose', close()],
  ]);
  assert.deepEqual(out.map((n) => n.method), ['textDocument/didOpen', 'textDocument/didChange', 'textDocument/didChange']);
  assert.deepEqual([versionOf(out[2]), textOf(out[2])], [3, 'p']);
});

test('a writer\'s didClose sends nothing when the next client already has the server\'s text', () => {
  const { out } = run([
    ['page', 'textDocument/didOpen', open('same')],
    ['worker', 'textDocument/didOpen', open('same')],
    ['page', 'textDocument/didClose', close()],
  ]);
  assert.deepEqual(out.map((n) => n.method), ['textDocument/didOpen']);
});

test('a non-writer\'s didClose sends nothing; the last didClose closes; closeAllOf closes every URI the client held', () => {
  const mid = run([
    ['page', 'textDocument/didOpen', open('p')],
    ['worker', 'textDocument/didOpen', open('p')],
    ['worker', 'textDocument/didClose', close()],
  ]);
  assert.deepEqual(mid.out.map((n) => n.method), ['textDocument/didOpen']);
  const last = syncDocument(mid.docs, 'page', 'textDocument/didClose', close());
  assert.deepEqual(last.out, [{ method: 'textDocument/didClose', params: { textDocument: { uri: URI } } }]);
  assert.equal(last.docs.size, 0);

  const held = run([['page', 'textDocument/didOpen', open('1')], ['page', 'textDocument/didOpen', open('2', OTHER)], ['worker', 'textDocument/didOpen', open('1')]]);
  const gone = closeAllOf(held.docs, 'page');
  assert.deepEqual(gone.out.map((n) => (n.params as { textDocument: { uri: string } }).textDocument.uri), [OTHER]);
  assert.deepEqual([...gone.docs.keys()], [URI]);
  assert.deepEqual(closeAllOf(gone.docs, 'nobody').out, []);
});

test('a didChange or didSave from a client that never opened the URI, or malformed params, changes nothing', () => {
  const opened = run([['page', 'textDocument/didOpen', open('p')]]).docs;
  for (const [method, params] of [
    ['textDocument/didChange', change([{ text: 'x' }])],
    ['textDocument/didSave', close()],
  ] as const) {
    const synced = syncDocument(opened, 'worker', method, params);
    assert.deepEqual(synced.out, []);
    assert.equal(synced.docs, opened);
  }
  for (const [method, params] of [
    ['textDocument/didOpen', { textDocument: { uri: 3, text: 'x' } }],
    ['textDocument/didOpen', { textDocument: { uri: OTHER } }],
    ['textDocument/didOpen', null],
    ['textDocument/didChange', change([{ range: 'bad', text: 1 }])],
    ['textDocument/didChange', { textDocument: {} }],
    ['textDocument/didClose', {}],
  ] as const) {
    const synced = syncDocument(opened, 'page', method, params);
    assert.deepEqual(synced.out, [], method);
    assert.equal(synced.docs, opened);
  }
});

test('didSave from a client with the URI open is forwarded unchanged; nothing is mutated', () => {
  const before = run([['page', 'textDocument/didOpen', open('p')]]).docs;
  const snapshot = new Map(before);
  const save = { textDocument: { uri: URI }, text: 'p' };
  const synced = syncDocument(before, 'page', 'textDocument/didSave', save);
  assert.deepEqual(synced.out, [{ method: 'textDocument/didSave', params: save }]);
  syncDocument(before, 'page', 'textDocument/didChange', change([{ text: 'q' }]));
  assert.deepEqual(before, snapshot);
  assert.equal(before.get(URI)?.version, 1);
});
