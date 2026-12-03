import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createDecoder, frame } from '../src/lsp-framing.js';
import { LSP_MUX_JS } from '../src/lsp-mux-manifest.js';
import { fileUri } from '../src/lsp-uri.js';
import { until } from './lsp-helpers.js';
import { tempDir } from './temp-dir.js';

// A server named by argv[2]: incremental sync and hover; on didOpen one diagnostic naming itself and its args (the language's own with a
// source, a checker's without); hive/name answers its name; hive/crash exits 3
const FAKE_SERVER = `
const [name, ...args] = process.argv.slice(2);
let pending = Buffer.alloc(0);
const send = (m) => { const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...m })); process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body])); };
const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
function handle(m) {
  if (m.method === 'initialize') send({ id: m.id, result: { capabilities: { textDocumentSync: 2, hoverProvider: true } } });
  else if (m.method === 'textDocument/didOpen') send({ method: 'textDocument/publishDiagnostics', params: { uri: m.params.textDocument.uri, diagnostics: [{ range, message: [name, ...args].join(' '), ...(name === 'ts' ? { source: 'ts' } : {}) }] } });
  else if (m.method === 'hive/name') send({ id: m.id, result: name });
  else if (m.method === 'hive/crash') process.exit(3);
  else if (m.method === 'shutdown') send({ id: m.id, result: null });
  else if (m.method === 'exit') process.exit(0);
}
process.stdin.on('end', () => process.exit(0)); // the mux's end must not leave a test's server running
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const end = pending.indexOf('\\r\\n\\r\\n');
    if (end < 0) return;
    const length = Number(/Content-Length: (\\d+)/i.exec(pending.subarray(0, end).toString())[1]);
    if (pending.length < end + 4 + length) return;
    const body = pending.subarray(end + 4, end + 4 + length).toString();
    pending = pending.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});`;

// The worktree's own copy of a checker: a sh script on POSIX, a .cmd on win32, as findCandidate finds each
async function projectCopy(worktree: string, binary: string, fake: string): Promise<void> {
  const bin = join(worktree, 'node_modules', '.bin');
  await mkdir(bin, { recursive: true });
  if (process.platform === 'win32') {
    await writeFile(join(bin, `${binary}.cmd`), `@"${process.execPath}" "${fake}" ${binary}-project %*\r\n`);
    return;
  }
  await writeFile(join(bin, binary), `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${binary}-project "$@"\n`);
  await chmod(join(bin, binary), 0o755);
}

interface Client {
  request(id: number, method: string, params: unknown): Promise<Record<string, unknown>>;
  notify(method: string, params?: unknown): void;
  diagnostics(uri: string): Record<string, unknown>[] | undefined;
  stderr(): string;
  exited: Promise<number | null>;
  child: ChildProcess;
}
function startMux(t: TestContext, manifest: string, cwd: string): Client {
  const child = spawn(process.execPath, [LSP_MUX_JS, manifest], { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  t.after(() => { child.kill(); });
  const got: Record<string, unknown>[] = [];
  let stderr = '';
  child.stdout.on('data', createDecoder((m) => { got.push(m as Record<string, unknown>); }, () => undefined));
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  const exited = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
  const send = (m: object): void => { child.stdin.write(frame({ jsonrpc: '2.0', ...m })); };
  return {
    child, exited, stderr: () => stderr,
    notify: (method, params) => send({ method, params }),
    request: async (id, method, params) => { send({ id, method, params }); await until(() => got.some((m) => m.id === id)); return got.find((m) => m.id === id) ?? {}; },
    diagnostics: (uri) => (got.filter((m) => m.method === 'textDocument/publishDiagnostics' && (m.params as { uri: string }).uri === uri).at(-1)?.params as { diagnostics: Record<string, unknown>[] } | undefined)?.diagnostics,
  };
}

async function fixture(t: TestContext): Promise<{ manifest: string; worktree: string }> {
  const dir = await tempDir(t, 'mux-');
  const fake = join(dir, 'fake-server.mjs');
  await writeFile(fake, FAKE_SERVER);
  const worktree = join(dir, 'wt');
  await projectCopy(worktree, 'biome', fake);
  const manifest = join(dir, 'mux-typescript-language-server.json');
  await writeFile(manifest, JSON.stringify({ primary: { command: process.execPath, args: [fake, 'ts'] }, checkers: [
    { id: 'biome', hive: { command: process.execPath, args: [fake, 'biome-hive'] }, project: { candidates: ['node_modules/.bin/biome'], args: ['lsp-proxy'] } },
    { id: 'oxlint', project: { candidates: ['node_modules/.bin/oxlint'], args: ['--lsp'] } },
  ] }));
  return { manifest, worktree };
}

test('the mux runs the worktree\'s copy of a checker before the Hive\'s, skips one it cannot launch, merges diagnostics and keeps requests the language server\'s (F5F62API-1)', async (t) => {
  const { manifest, worktree } = await fixture(t);
  const mux = startMux(t, manifest, worktree);
  const init = await mux.request(1, 'initialize', { processId: null, rootUri: fileUri(worktree), capabilities: {} });
  assert.deepEqual(init.result, { capabilities: { textDocumentSync: { openClose: true, change: 1, save: true }, hoverProvider: true } });
  mux.notify('initialized', {});
  const uri = fileUri(join(worktree, 'a.ts'));
  mux.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'typescript', version: 1, text: 'x' } });
  await until(() => mux.diagnostics(uri)?.length === 2);
  assert.deepEqual(mux.diagnostics(uri)?.map((d) => [d.source, d.message]), [['ts', 'ts'], ['biome', 'biome-project lsp-proxy']]);
  assert.equal((await mux.request(2, 'hive/name', {})).result, 'ts');
  assert.match(mux.stderr(), /hive lsp mux: oxlint skipped/);
  assert.equal(mux.stderr().includes(process.execPath), false, 'no command line on stderr');
  await mux.request(3, 'shutdown', null);
  mux.notify('exit');
  assert.equal(await mux.exited, 0);
});

test('the primary\'s exit ends the mux with its code (F5F62API-1)', async (t) => {
  const { manifest, worktree } = await fixture(t);
  const mux = startMux(t, manifest, worktree);
  await mux.request(1, 'initialize', { processId: null, rootUri: fileUri(worktree), capabilities: {} });
  mux.notify('hive/crash');
  assert.equal(await mux.exited, 3);
});

test('the client gone ends the mux (F5F62API-1)', async (t) => {
  const { manifest, worktree } = await fixture(t);
  const mux = startMux(t, manifest, worktree);
  await mux.request(1, 'initialize', { processId: null, rootUri: fileUri(worktree), capabilities: {} });
  mux.child.stdin?.end();
  assert.equal(await mux.exited, 0);
});

test('SIGTERM ends the mux with its children, code 0 (F5F62API-1)', { skip: process.platform === 'win32' && 'win32 has no POSIX signal: kill is TerminateProcess' }, async (t) => {
  const { manifest, worktree } = await fixture(t);
  const mux = startMux(t, manifest, worktree);
  await mux.request(1, 'initialize', { processId: null, rootUri: fileUri(worktree), capabilities: {} });
  mux.child.kill('SIGTERM');
  assert.equal(await mux.exited, 0);
});

test('a primary that cannot start ends the mux with one stderr line that never holds the command (F5F62API-1)', async (t) => {
  const dir = await tempDir(t, 'mux-');
  const manifest = join(dir, 'mux-x.json');
  const missing = join(dir, 'no-such-server');
  await writeFile(manifest, JSON.stringify({ primary: { command: missing, args: [] }, checkers: [{ id: 'biome', hive: { command: missing, args: [] } }] }));
  const mux = startMux(t, manifest, dir);
  assert.equal(await mux.exited, 1);
  assert.match(mux.stderr(), /hive lsp mux: the language server could not start\n/);
  assert.equal(mux.stderr().includes(missing), false);
});

test('a manifest the mux cannot read exits 2 with one stderr line (F5F62API-1)', async (t) => {
  const dir = await tempDir(t, 'mux-');
  const manifest = join(dir, 'mux-x.json');
  await writeFile(manifest, JSON.stringify({ primary: { command: process.execPath, args: [] } }));
  const mux = startMux(t, manifest, dir);
  assert.equal(await mux.exited, 2);
  assert.match(mux.stderr(), /^hive lsp mux: the manifest is not one the mux reads \(checkers\)\n$/);
});

test('lsp-mux-main.js ships in the compiled output beside run.js, which the package already holds (F5F62API-1)', () => {
  assert.equal(basename(LSP_MUX_JS), 'lsp-mux-main.js');
  assert.ok(existsSync(LSP_MUX_JS));
  assert.ok(existsSync(join(dirname(LSP_MUX_JS), 'run.js')));
});
