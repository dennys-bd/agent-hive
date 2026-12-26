// The Hive's Node of a test (#1314): a small archive whose node is a script that runs this test's own Node, over a local server that counts
// what was asked, and a store over it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHiveNodes, type NodePin, type NodeStore, type NodeStoreDeps } from '../src/wsl/hive-node.js';
import { tarGzOf } from './editor-stubs.js';

const RUNS = `exec '${process.execPath}' "$@"\n`;
export const REAL_NODE = `#!/bin/sh\n${RUNS}`;
/** A node that says it is `version` when asked, and is this test's own for anything else. */
export const answering = (version: string): string => `#!/bin/sh\nif [ "$1" = --version ]; then echo v${version}; exit 0; fi\n${RUNS}`;

export interface NodeServer {
  pin: NodePin;
  hits(): number;
  setDown(isDown: boolean): void; // a 503 for every request until it is up again
  hold(): () => void; // requests wait for the answer until the function it returns is called
}

/** script: the archive's node. sha256: the pin's, when it must not match. */
export async function nodeServer(t: TestContext, { version = process.versions.node, script = REAL_NODE, sha256 }: { version?: string; script?: string; sha256?: string } = {}): Promise<NodeServer> {
  const entry = `node-v${version}-test/bin/node`;
  const body = tarGzOf({ [`node-v${version}-test/README.md`]: 'not needed', [entry]: script, [`node-v${version}-test/LICENSE`]: 'x'.repeat(4096) });
  let hits = 0;
  let isDown = false;
  let gate: Promise<void> = Promise.resolve();
  const server = createServer((_req, res) => {
    hits += 1;
    void gate.then(() => {
      if (isDown) { res.writeHead(503); res.end(); return; }
      res.writeHead(200, { 'content-length': body.length });
      res.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/node-v${version}.tar.gz`;
  return {
    pin: { version, url, entry, sha256: sha256 ?? createHash('sha256').update(body).digest('hex') },
    hits: () => hits, setDown: (down) => { isDown = down; },
    hold: () => {
      let release = (): void => undefined;
      gate = new Promise((resolve) => { release = resolve; });
      return () => release();
    },
  };
}

export interface TestStore { nodes: NodeStore; told: string[]; lines: string[] } // told: each machine onNode named, with its state then

export function storeOver(t: TestContext, { pin }: Pick<NodeServer, 'pin'>, home: string, over: Partial<NodeStoreDeps> = {}): TestStore {
  const told: string[] = [];
  const lines: string[] = [];
  const nodes: NodeStore = createHiveNodes({
    home, pin, limits: { allowHttp: true }, log: (line) => { lines.push(line); },
    onNode: (machine) => { told.push(`${machine} ${nodes.stateOf(machine) ?? 'done'}`); }, ...over,
  });
  t.after(() => nodes.close());
  return { nodes, told, lines };
}

/** A store that holds nothing, for a rig whose distros need no Node. */
export const NO_NODES: Pick<NodeStore, 'stateOf' | 'forget'> = { stateOf: () => undefined, forget: () => undefined };

const TRIES = 1000;
export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < TRIES; i += 1) {
    if (await check()) return;
    await sleep(10);
  }
  assert.fail(`${what}: never`);
}
