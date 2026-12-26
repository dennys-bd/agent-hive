import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { CatalogLoad, SchemaCatalog } from '../src/json-schemas.js';
import type { LspPeer } from '../src/lsp-process.js';

/** The stub server, read from the repo: .mjs files are not copied to dist/ (#780). */
export const LSP_STUB = fileURLToPath(new URL('../../test/fixtures/lsp-stub.mjs', import.meta.url));

/** A client of a process that records what it was sent and how it was closed. */
export interface FakePeer extends LspPeer { sent: Record<string, unknown>[]; closed?: { code: number; reason: string } }
export const fakePeer = (): FakePeer => {
  const peer: FakePeer = { sent: [], send: (m) => { peer.sent.push(m as Record<string, unknown>); }, close: (code, reason) => { peer.closed = { code, reason }; } };
  return peer;
};

// Generous: a loaded machine starts a node stub slowly
export async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 4000 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), 'condition not met in time');
}

/** A page's socket on the LSP host: what it was sent, how it was closed, and the page's side played by the test. */
export class FakeSocket extends EventEmitter {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  closed?: { code: number; reason: string };
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(code: number, reason: string): void { if (this.closed) return; this.closed = { code, reason }; this.readyState = 3; this.emit('close'); }
  fromPage(message: object): void { this.emit('message', Buffer.from(JSON.stringify(message)), false); }
}

/** A catalog that answers every load with `loaded` and counts the loads. */
export const catalog = (loaded: CatalogLoad): SchemaCatalog & { loads: number } => {
  const stub = { loads: 0, load: async (): Promise<CatalogLoad> => { stub.loads += 1; return loaded; } };
  return stub;
};
