import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import type { IncomingMessage } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { type WebSocket, WebSocketServer } from 'ws';
import { type BridgeIo, runBridge, USAGE_EXIT } from '../src/lsp-bridge.js';
import { createDecoder, frame } from '../src/lsp-framing.js';
import { newSecret } from '../src/secret.js';
import { until } from './lsp-helpers.js';
import { tempDir } from './temp-dir.js';

// The bridge Claude Code's LSP tool runs in place of a language server (F5F62API-2): stdio on one side, the Hive's worker route on the other.

const BRIDGE_JS = fileURLToPath(new URL('../src/lsp-bridge.js', import.meta.url));

async function listen(onConnection: (ws: WebSocket, req: IncomingMessage) => void): Promise<{ server: WebSocketServer; port: number }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  server.on('connection', onConnection);
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return { server, port: address.port };
}

const closeAll = (server: WebSocketServer): Promise<void> => new Promise<void>((resolve) => {
  for (const client of server.clients) client.terminate();
  server.close(() => resolve());
});

async function hive(t: TestContext, onConnection: (ws: WebSocket, req: IncomingMessage) => void): Promise<number> {
  const { server, port } = await listen(onConnection);
  t.after(() => closeAll(server));
  return port;
}

async function envFor(t: TestContext, port: number): Promise<{ secret: string; env: NodeJS.ProcessEnv }> {
  const dir = await tempDir(t, 'bridge-');
  const secret = newSecret();
  await writeFile(join(dir, 'hive.secret'), `x-hive-secret: ${secret}\n`);
  return { secret, env: { HIVE_PORT: String(port), HIVE_PTY_ID: 'pty 1', HIVE_SECRET_FILE: join(dir, 'hive.secret') } };
}

const streams = (): BridgeIo & { stdin: PassThrough; stdout: PassThrough; errText(): string } => {
  const io = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() };
  let err = '';
  io.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
  return { ...io, errText: () => err };
};

test('the bridge sends the secret header to the worker route, drops the hello and round-trips LSP frames; stdin\'s end exits 0 (F5F62API-2)', async (t) => {
  let seen: { url?: string; secret?: string | string[] } = {};
  const port = await hive(t, (ws, req) => {
    seen = { url: req.url, secret: req.headers['x-hive-secret'] };
    ws.send(JSON.stringify({ root: '/r', log: { channel: 'c', run: 'r' } }));
    ws.on('message', (raw) => ws.send(JSON.stringify({ jsonrpc: '2.0', id: (JSON.parse(raw.toString()) as { id: number }).id, result: 'ok' })));
  });
  const { secret, env } = await envFor(t, port);
  const io = streams();
  const done = runBridge(['pyright', 'pyright-langserver'], env, io);
  io.stdin.write(frame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }));
  const out: unknown[] = [];
  io.stdout.on('data', createDecoder((m) => out.push(m), assert.fail));
  await until(() => out.length === 1);
  io.stdin.end();
  assert.equal(await done, 0);
  assert.deepEqual(out, [{ jsonrpc: '2.0', id: 1, result: 'ok' }], 'no hello');
  assert.deepEqual(seen, { url: '/ptys/pty%201/lsp/pyright?bin=pyright-langserver', secret });
  assert.equal(io.errText().includes(secret), false);
});

test('stdin is read only once the hello arrives: a host that attaches its listener late still answers initialize (F5F62API-2)', async (t) => {
  const port = await hive(t, (ws) => {
    // as the daemon: the listener comes after an async resolve, and a frame received before it is dropped
    setTimeout(() => {
      ws.on('message', (raw) => ws.send(JSON.stringify({ jsonrpc: '2.0', id: (JSON.parse(raw.toString()) as { id: number }).id, result: 'ok' })));
      ws.send(JSON.stringify({ root: '/r' }));
    }, 50);
  });
  const { env } = await envFor(t, port);
  const io = streams();
  const done = runBridge(['pyright', 'pyright-langserver'], env, io);
  io.stdin.write(frame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }));
  const out: unknown[] = [];
  io.stdout.on('data', createDecoder((m) => out.push(m), assert.fail));
  await until(() => out.length === 1);
  assert.deepEqual(out, [{ jsonrpc: '2.0', id: 1, result: 'ok' }]);
  io.stdin.end();
  assert.equal(await done, 0);
});

test('the client\'s exit notification closes the socket with 1000 and exits 0 without waiting for stdin, and is not forwarded', async (t) => {
  const received: string[] = [];
  let closeCode = 0;
  const port = await hive(t, (ws) => {
    ws.send(JSON.stringify({ root: '/r' }));
    ws.on('message', (raw) => received.push(raw.toString()));
    ws.on('close', (code) => { closeCode = code; });
  });
  const { env } = await envFor(t, port);
  const io = streams();
  const done = runBridge(['pyright', 'pyright-langserver'], env, io);
  io.stdin.write(frame({ jsonrpc: '2.0', method: 'exit' })); // stdin is never ended
  assert.equal(await done, 0);
  await until(() => closeCode !== 0);
  assert.equal(closeCode, 1000);
  assert.deepEqual(received, []);
  assert.equal(io.errText(), '');
});

test('a 4404 close exits 1 with the code and reason on stderr, never the secret', async (t) => {
  const port = await hive(t, (ws) => ws.close(4404, 'not installed'));
  const { secret, env } = await envFor(t, port);
  const io = streams();
  assert.equal(await runBridge(['pyright', 'pyright-langserver'], env, io), 1);
  assert.equal(io.errText(), 'language server closed: 4404 not installed\n');
  assert.equal(io.errText().includes(secret), false);
});

test('a close with 1000 from the host exits 0 and still says why on stderr (F5F62API-2)', async (t) => {
  const port = await hive(t, (ws) => ws.close(1000, 'stopping'));
  const { env } = await envFor(t, port);
  const io = streams();
  assert.equal(await runBridge(['pyright', 'pyright-langserver'], env, io), 0);
  assert.equal(io.errText(), 'language server closed: 1000 stopping\n');
});

test('no Hive on the port exits 1 with the reason', async (t) => {
  const { server, port } = await listen(() => undefined);
  await closeAll(server); // the port is free again: nothing listens there
  const { env } = await envFor(t, port);
  const io = streams();
  assert.equal(await runBridge(['pyright', 'pyright-langserver'], env, io), 1);
  assert.match(io.errText(), /^language server closed: 1006 .*ECONNREFUSED/);
});

test('a secret file with no header line, or none at all, exits 1 without connecting', async (t) => {
  const dir = await tempDir(t, 'bridge-');
  await writeFile(join(dir, 'hive.secret'), 'not a header line\n');
  const base = { HIVE_PORT: '1', HIVE_PTY_ID: 'p' };
  for (const file of [join(dir, 'hive.secret'), join(dir, 'absent')]) {
    const io = streams();
    assert.equal(await runBridge(['pyright', 'pyright-langserver'], { ...base, HIVE_SECRET_FILE: file }, io), 1);
    assert.equal(io.errText(), 'language server closed: no Hive secret\n');
  }
});

test('a missing env name or argument exits 2 with the usage line, in process and as the built script', async () => {
  const io = streams();
  assert.equal(await runBridge(['pyright'], { HIVE_PORT: '1', HIVE_PTY_ID: 'p', HIVE_SECRET_FILE: 'f' }, io), USAGE_EXIT);
  assert.match(io.errText(), /^usage: /);
  await assert.rejects(promisify(execFile)(process.execPath, [BRIDGE_JS, 'pyright', 'pyright-langserver'], { env: { PATH: process.env.PATH } }), { code: USAGE_EXIT });
});
