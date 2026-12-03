// One server document per URI for the clients that share a language server (F5F62API-2). The server gets the first open and the last close,
// and its text is that of whichever client changed it last; every change reaches it as a full-text didChange with the host's own version
// counter, so two clients' own version numbers never meet. Pure: every update builds new Maps.

export interface Doc<C> { readonly languageId: string; readonly version: number; readonly writer: C; readonly texts: ReadonlyMap<C, string> }
export type Docs<C> = ReadonlyMap<string, Doc<C>>;
export interface ServerNote { readonly method: string; readonly params: unknown }
export interface Synced<C> { readonly docs: Docs<C>; readonly out: readonly ServerNote[] }

const DID_OPEN = 'textDocument/didOpen';
const DID_CHANGE = 'textDocument/didChange';
const DID_SAVE = 'textDocument/didSave';
const DID_CLOSE = 'textDocument/didClose';
export const SYNC_METHODS: ReadonlySet<string> = new Set([DID_OPEN, DID_CHANGE, DID_SAVE, DID_CLOSE]);

interface Position { line: number; character: number }
const EOL = /\r\n|\r|\n/g;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPosition = (value: unknown): value is Position => isRecord(value) && typeof value.line === 'number' && typeof value.character === 'number';
const lineStarts = (text: string): number[] => [0, ...[...text.matchAll(EOL)].map((m) => m.index + m[0].length)];

// LSP counts characters in UTF-16 code units, which is what a JS string index is; past a line's end means the line's end
function offsetAt(text: string, starts: readonly number[], pos: Position): number {
  if (pos.line < 0) return 0;
  if (pos.line >= starts.length) return text.length;
  const start = starts[pos.line];
  const line = text.slice(start, starts[pos.line + 1] ?? text.length).replace(/\r\n$|\r$|\n$/, '');
  return start + Math.min(Math.max(pos.character, 0), line.length);
}

function applyOne(text: string, change: unknown): string | undefined {
  if (!isRecord(change) || typeof change.text !== 'string') return undefined;
  if (change.range === undefined) return change.text;
  const range = change.range;
  if (!isRecord(range) || !isPosition(range.start) || !isPosition(range.end)) return undefined;
  const starts = lineStarts(text);
  const from = offsetAt(text, starts, range.start);
  // an inverted range would duplicate text; it is read as an insertion at its start
  return text.slice(0, from) + change.text + text.slice(Math.max(from, offsetAt(text, starts, range.end)));
}

/** `text` after `changes` (full, or a range in UTF-16 line/character); undefined when a change cannot be read. */
export function applyChanges(text: string, changes: unknown): string | undefined {
  if (!Array.isArray(changes)) return undefined;
  let current: string | undefined = text;
  for (const change of changes) {
    current = applyOne(current, change);
    if (current === undefined) return undefined;
  }
  return current;
}

const note = (method: string, params: unknown): ServerNote => ({ method, params });
const fullChange = (uri: string, version: number, text: string): ServerNote => note(DID_CHANGE, { textDocument: { uri, version }, contentChanges: [{ text }] });
const withDoc = <C>(docs: Docs<C>, uri: string, doc: Doc<C>): Docs<C> => new Map(docs).set(uri, doc);
const unchanged = <C>(docs: Docs<C>): Synced<C> => ({ docs, out: [] });

function open<C>(docs: Docs<C>, client: C, uri: string, params: Record<string, unknown>): Synced<C> {
  const item = params.textDocument as Record<string, unknown>;
  if (typeof item.text !== 'string') return unchanged(docs);
  const doc = docs.get(uri);
  if (doc !== undefined) return { docs: withDoc(docs, uri, { ...doc, texts: new Map(doc.texts).set(client, item.text) }), out: [] };
  const languageId = typeof item.languageId === 'string' ? item.languageId : '';
  const created: Doc<C> = { languageId, version: 1, writer: client, texts: new Map([[client, item.text]]) };
  return { docs: withDoc(docs, uri, created), out: [note(DID_OPEN, { textDocument: { uri, languageId, version: 1, text: item.text } })] };
}

function change<C>(docs: Docs<C>, client: C, uri: string, params: Record<string, unknown>): Synced<C> {
  const doc = docs.get(uri);
  const before = doc?.texts.get(client);
  if (doc === undefined || before === undefined) return unchanged(docs);
  const text = applyChanges(before, params.contentChanges);
  if (text === undefined) return unchanged(docs);
  const version = doc.version + 1;
  return { docs: withDoc(docs, uri, { ...doc, version, writer: client, texts: new Map(doc.texts).set(client, text) }), out: [fullChange(uri, version, text)] };
}

function close<C>(docs: Docs<C>, client: C, uri: string): Synced<C> {
  const doc = docs.get(uri);
  if (doc === undefined || !doc.texts.has(client)) return unchanged(docs);
  const texts = new Map(doc.texts);
  texts.delete(client);
  const rest = new Map(docs);
  if (texts.size === 0) {
    rest.delete(uri);
    return { docs: rest, out: [note(DID_CLOSE, { textDocument: { uri } })] };
  }
  if (doc.writer !== client) return { docs: rest.set(uri, { ...doc, texts }), out: [] };
  const [writer, text] = [...texts][0]; // the first remaining client in insertion order takes over
  const isSame = text === doc.texts.get(client);
  const version = isSame ? doc.version : doc.version + 1;
  return { docs: rest.set(uri, { ...doc, version, writer, texts }), out: isSame ? [] : [fullChange(uri, version, text)] };
}

/** One client's sync notification against the per-URI state: the new state and what the server must get. */
export function syncDocument<C>(docs: Docs<C>, client: C, method: string, params: unknown): Synced<C> {
  if (!isRecord(params) || !isRecord(params.textDocument) || typeof params.textDocument.uri !== 'string') return unchanged(docs);
  const uri = params.textDocument.uri;
  switch (method) {
    case DID_OPEN: return open(docs, client, uri, params);
    case DID_CHANGE: return change(docs, client, uri, params);
    case DID_SAVE: return docs.get(uri)?.texts.has(client) ? { docs, out: [note(DID_SAVE, params)] } : unchanged(docs);
    case DID_CLOSE: return close(docs, client, uri);
    default: return unchanged(docs);
  }
}

/** A client gone: didClose for every URI it still had open. */
export function closeAllOf<C>(docs: Docs<C>, client: C): Synced<C> {
  const next = new Map(docs); // one copy, however many URIs the client had open
  const out: ServerNote[] = [];
  for (const [uri, doc] of docs) {
    if (!doc.texts.has(client)) continue;
    const closed = close(new Map([[uri, doc]]), client, uri);
    const after = closed.docs.get(uri);
    if (after === undefined) next.delete(uri); else next.set(uri, after);
    out.push(...closed.out);
  }
  return { docs: next, out };
}
