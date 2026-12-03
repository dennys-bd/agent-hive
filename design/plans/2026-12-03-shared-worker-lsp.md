# Implementation Plan: share the Hive's LSP host with the workers (F5F62API-2)

**Goal:** a worker's Claude Code reaches language servers through the daemon's LSP host instead of starting its own. When a worker and the editor pane work on the same worktree, each binary runs once there.

**Architecture:** each entry in a workspace's `.lsp.json` now launches a small stdio↔WebSocket bridge (`node dist/src/lsp-bridge.js <server> <binary>`) in place of the server binary. The bridge connects to a new pty socket route, `/ptys/:pty/lsp/:server?bin=`. That route is admitted by Host plus the `x-hive-secret` header, with no Origin check. The daemon resolves the pty to its activity and calls the existing `lsp.attach`. Inside `LspProcess`, a new pure arbiter (`src/lsp-documents.ts`) keeps one server document per URI: the server gets the first open and the last close, and its text is that of whichever client changed it last. Every change reaches the server as a full-text `didChange` with the host's own version counter.

**Tech Stack:** Node 24, TypeScript strict ESM, `ws` ^8.22 (already in `dependencies`), `node:test` + `node:assert/strict`, pnpm.

**Spec:** `design/specs/2026-12-03-shared-worker-lsp-design.md`

## Global Constraints

- Node 24, pnpm, TypeScript strict, no `any`.
- ESM: every relative import ends in `.js`.
- `execFile` with argv arrays, never a shell string.
- The reducer in `src/orchestrator.ts` stays untouched and immutable.
- No new runtime dependency.
- Tokens and secrets never go in argv, a log line or a test fixture. Tests make the secret at runtime with `newSecret()` or use `SECRET` from `test/secret-client.ts`.
- No machine-specific values (absolute home paths, account names) in `src/`, `test/` or `assets/`.
- Files under 400 lines, functions under 50 lines. Comments in English and say why.
- Conventional commits, no `Co-Authored-By`.
- `pnpm test:affected` must be green before every commit.
- A win32 branch takes `platform: NodeJS.Platform` and uses `path.win32` / `path.posix` explicitly. A test that cannot hold on Windows uses node:test `skip` with a reason from `test/posix-only.ts`. None is expected here.
- New test files: `test/lsp-documents.test.ts` and `test/lsp-bridge.test.ts`.

## Facts checked in the code (and spec claims corrected)

1. **The secret file holds a header line, not a bare secret.** `HIVE_SECRET_FILE` is `<home>/hive.secret` and contains `x-hive-secret: <64 hex>\n` (`writeDaemonSecret`, `src/daemon-files.ts:86`). curl sends it with `-H @file`. The bridge has to parse that line. The plan exports the existing `SECRET_LINE` parse from `daemon-files.ts` as `secretOfLine` rather than duplicating the regex.
2. **`presentedSecret` also accepts the port's cookie** (`src/secret.ts:54`). Since the worker route skips the Origin check, accepting the cookie would let any page on another 127.0.0.1 port (same-site for cookies) open the route. So the worker route only accepts the `x-hive-secret` **header**, which a browser cannot set on a WebSocket. The spec says "secret header", so this is a tightening rather than a contradiction.
3. **`ptyOf` returns the workspace, not the activity id** (`src/server-semaphores.ts:41`). Its activity lookup (worker runId, then terminal, then commands-stage pty) is extracted as `activityOfPty(state, ptyId)`, and `ptyOf` calls it. That keeps decision 4's single lookup path.
4. **`ws` is already a runtime dependency** (`package.json:73`). `ws` does not use proxies unless you pass it an agent, so "never through a proxy" holds without extra code.
5. **The build emits the bridge where the plan expects it.** `tsc` (rootDir `.`, outDir `dist`) writes `dist/src/lsp-bridge.js`, and tests run from `dist/test/`. `new URL('./lsp-bridge.js', import.meta.url)` inside `dist/src/worker-lsp.js` therefore resolves to the built bridge, the same way `bin/hive.js` finds `dist/`. Windows packaging uses `asar: false` and ships `dist/**`, so system `node` can run the file.
6. **The hello is always the first frame.** `connect` in `lsp-host.ts` calls `proc.join` and then `socket.send(hello)` synchronously, so no diagnostic can arrive before it. A refused attach closes the socket without sending a hello.
7. **The test stub can report what the server received.** `test/fixtures/lsp-stub.mjs` answers `hive/notified` with every notification it got, which the process test uses to check what reached the server.
8. **Only local workers load the LSP plugin.** `lspDir` is used only by `machine-local-pty.ts` and `server-terminals.ts`. WSL workers are unaffected, and the host-path bridge never reaches a distro.
9. **Spec claim dropped:** "`attach` takes the client kind only to label the console run's peer joins". There is no peer-join line in the console today, and adding one means a new `LspProcess` method. See Assumptions A1.
10. **Spec gap:** the bridge needs `node` on the workspace's PATH even for servers that are not Node-based (gopls, clangd). Before this change, a workspace with only gopls and no node got a plugin. Now it gets none (Assumptions A3). The existing `worker-lsp` tests that use `PATH: ''` are updated to `PATH: NODE_DIR`.

## File map

| File | Responsibility |
|---|---|
| `src/lsp-documents.ts` (new) | Pure per-URI arbiter plus `applyChanges` for full and incremental UTF-16 `contentChanges` |
| `src/lsp-process.ts` | `notifyFromPeer` sends didOpen, didChange, didSave and didClose through the arbiter; `leave` closes the leaving peer's URIs |
| `src/server-semaphores.ts` | Extract `activityOfPty`; `ptyOf` calls it |
| `src/server-pty-socket.ts` | `workerLsp` route; Host plus header-secret admission without Origin; pty→activity resolution; close 4400 when the pty has no activity |
| `src/server.ts` | Pass `activityOf` to `attachPtySocket` (one line) |
| `src/daemon-files.ts` | Export `secretOfLine`; `readDaemonSecret` uses it |
| `src/lsp-bridge.ts` (new) | stdio↔WebSocket bridge, `runBridge` plus the main guard |
| `src/worker-lsp.ts` | `BRIDGE_JS`; `renderWorkerLsp` entries point at node and the bridge; header comment updated |
| `src/lsp-host.ts` | Header comment only (worker clients) |
| `test/lsp-documents.test.ts` (new) | Arbiter and `applyChanges` |
| `test/lsp-process.test.ts` | Two peers on one URI, leave hand-over, diagnostics after a leave |
| `test/server-pty-socket.test.ts` | Worker route admission and resolution; the page route still needs Origin |
| `test/server-semaphores.test.ts` | `activityOfPty` |
| `test/lsp-bridge.test.ts` (new) | Bridge against a local `ws` server, plus one spawned run of the compiled script |
| `test/worker-lsp.test.ts` | Bridge entries; node required; PATH fixtures updated |

## Tasks

### Task 1: pure document arbiter (`src/lsp-documents.ts`)

**Files:** `src/lsp-documents.ts` (new, under 150 lines), `test/lsp-documents.test.ts` (new)

**Interfaces:**
```ts
export interface Doc<C> { readonly languageId: string; readonly version: number; readonly writer: C; readonly texts: ReadonlyMap<C, string> }
export type Docs<C> = ReadonlyMap<string, Doc<C>>;
export interface ServerNote { readonly method: string; readonly params: unknown }
export interface Synced<C> { readonly docs: Docs<C>; readonly out: readonly ServerNote[] }

export const SYNC_METHODS: ReadonlySet<string>; // didOpen, didChange, didSave, didClose
/** `text` after `changes` (full, or a range in UTF-16 line/character); undefined when a change cannot be read. */
export function applyChanges(text: string, changes: unknown): string | undefined;
/** One client's sync notification against the per-URI state: the new state and what the server must get. */
export function syncDocument<C>(docs: Docs<C>, client: C, method: string, params: unknown): Synced<C>;
/** A client gone: didClose for every URI it still had open. */
export function closeAllOf<C>(docs: Docs<C>, client: C): Synced<C>;
```

**Rules (spec decisions 10 to 12):**
- `didOpen`, no doc for the URI: create the doc at version 1 with this client as writer, and send the server `didOpen` with that version.
- `didOpen`, doc exists: record this client's text and send nothing.
- `didChange` from a client that has the URI open: apply the changes to that client's text, make it the writer, increment the version, and send a full-text `didChange` (`contentChanges: [{ text }]`). From a client that has not opened the URI: drop it.
- `didSave`: forward unchanged when the client has the URI open, otherwise drop.
- `didClose`, last client: delete the doc and send `didClose`.
- `didClose` from a client that is not the writer: drop its text and send nothing.
- `didClose` from the writer while others remain: the first remaining client becomes the writer. If its text differs from the server's, send a full-text `didChange` with the version incremented.
- Malformed params (no string `uri`, no string `text`, unreadable change): return the state unchanged with `out: []`.
- Every update builds new `Map`s; nothing is mutated.

`applyChanges` sketch:
```ts
const EOL = /\r\n|\r|\n/g;
// LSP counts characters in UTF-16 code units, which is what a JS string index is; past a line's end means the line's end
function offsetAt(text: string, starts: readonly number[], pos: Position): number {
  if (pos.line >= starts.length) return text.length;
  const start = starts[pos.line];
  const line = text.slice(start, starts[pos.line + 1] ?? text.length).replace(/\r\n$|\r$|\n$/, '');
  return start + Math.min(Math.max(pos.character, 0), line.length);
}
```
`lineStarts(text)` is `[0, ...matchAll(EOL).map(m => m.index + m[0].length)]`. For each change: a ranged change splices at `offsetAt(start)` to `offsetAt(end)`, and a change without `range` replaces the whole text.

**Tests (`test/lsp-documents.test.ts`):**
```ts
const URI = 'file:///w/a.ts';
const open = (text: string) => ({ textDocument: { uri: URI, languageId: 'typescript', version: 7, text } });
const change = (contentChanges: unknown[]) => ({ textDocument: { uri: URI, version: 99 }, contentChanges });
const textOf = (n: ServerNote) => (n.params as { contentChanges: { text: string }[] }).contentChanges[0].text;

test('the first didOpen reaches the server with the host\'s version; a second client\'s didOpen of the same URI sends nothing (F5F62API-2)', () => {
  const a = syncDocument(new Map(), 'page', 'textDocument/didOpen', open('x'));
  assert.deepEqual(a.out, [{ method: 'textDocument/didOpen', params: { textDocument: { uri: URI, languageId: 'typescript', version: 1, text: 'x' } } }]);
  assert.deepEqual(syncDocument(a.docs, 'worker', 'textDocument/didOpen', open('y')).out, []);
});

test('a change from either client becomes a full-text didChange with the host\'s next version', () => { /* page opens, worker opens, worker changes [{ text: 'w' }] → version 2, text 'w'; page changes → version 3, page's text */ });

test('incremental changes apply across lines, with CRLF, past a line\'s end and with UTF-16 surrogate pairs', () => {
  const range = (sl: number, sc: number, el: number, ec: number, text: string) => ({ range: { start: { line: sl, character: sc }, end: { line: el, character: ec } }, text });
  assert.equal(applyChanges('one\ntwo\nthree', [range(0, 1, 2, 2, 'X')]), 'oXree');
  assert.equal(applyChanges('a\r\nb', [range(1, 0, 1, 0, 'Z')]), 'a\r\nZb');
  assert.equal(applyChanges('ab\ncd', [range(0, 10, 1, 0, '')]), 'abcd');
  assert.equal(applyChanges('a😀b', [range(0, 3, 0, 4, 'X')]), 'a😀X'); // 😀 is two code units
  assert.equal(applyChanges('a', [{ text: 'full' }, range(0, 4, 0, 4, '!')]), 'full!');
  assert.equal(applyChanges('a', [{ range: 'bad', text: 1 }]), undefined);
});

test('the last writer\'s didClose with another client open sends the other\'s text, not a didClose', () => {
  /* page opens 'p', worker opens 'p', worker changes to 'w', worker closes → out = [didChange version 3 text 'p'] */
});

test('a non-writer\'s didClose sends nothing; the last didClose closes; closeAllOf closes every URI the client held', () => { /* ... */ });

test('a didChange or didSave from a client that never opened the URI, or malformed params, changes nothing', () => { /* ... */ });
```

**Steps:**
- [ ] Write `test/lsp-documents.test.ts`. Run `pnpm build:tests && node --test dist/test/lsp-documents.test.js` and confirm it fails (missing module).
- [ ] Implement `src/lsp-documents.ts`.
- [ ] `pnpm test:affected` green.
- [ ] Commit: `feat: per-URI document arbiter for shared language servers`

### Task 2: arbitrate sync in `src/lsp-process.ts`

**Files:** `src/lsp-process.ts` (about 270 to 285 lines), `test/lsp-process.test.ts`

**Changes:**
```ts
import { closeAllOf, type Docs, SYNC_METHODS, type Synced, syncDocument } from './lsp-documents.js';
private docs: Docs<LspPeer> = new Map();

leave(peer: LspPeer): number {
  this.peers.delete(peer);
  this.sync(closeAllOf(this.docs, peer)); // the leaver's documents stay open for the others, on the text one of them has
  ...
}
// in notifyFromPeer, before the final this.write(message):
if (SYNC_METHODS.has(message.method)) return this.sync(syncDocument(this.docs, peer, message.method, message.params));

private sync({ docs, out }: Synced<LspPeer>): void {
  this.docs = docs;
  for (const note of out) this.write(note);
}
```
Requests are forwarded unchanged (decision 12), and `publishDiagnostics` is still broadcast (decision 13).

**Tests (added to `test/lsp-process.test.ts`):**
```ts
const URI = 'file:///w/root/a.py';
const didOpen = (text: string) => ({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri: URI, languageId: 'python', version: 1, text } } });
const didChange = (text: string) => ({ jsonrpc: '2.0', method: 'textDocument/didChange', params: { textDocument: { uri: URI, version: 5 }, contentChanges: [{ text }] } });
type Note = { method: string; params: { textDocument: { version?: number; text?: string }; contentChanges?: { text: string }[] } };

test('two clients of one URI: the server sees one didOpen; a leave keeps it open with the other\'s text, and diagnostics still reach the one left (F5F62API-2)', async (t) => {
  const { proc } = start();
  t.after(() => proc.stop());
  const [a, b] = [fakePeer(), fakePeer()];
  proc.join(a); proc.join(b);
  proc.fromPeer(a, didOpen('a'));
  proc.fromPeer(b, didOpen('a'));
  proc.fromPeer(b, didChange('b'));
  proc.leave(b);
  proc.fromPeer(a, { jsonrpc: '2.0', id: 9, method: 'hive/notified' });
  const notes = (await answer(a, 9)).result as Note[];
  assert.deepEqual(notes.map((n) => [n.method, n.params.textDocument.version, n.params.textDocument.text ?? n.params.contentChanges?.[0].text]),
    [['textDocument/didOpen', 1, 'a'], ['textDocument/didChange', 2, 'b'], ['textDocument/didChange', 3, 'a']]);
  proc.fromPeer(a, { jsonrpc: '2.0', id: 10, method: 'hive/ask' });
  await answer(a, 10);
  assert.equal(a.sent.filter((m) => m.method === 'textDocument/publishDiagnostics').length, 1);
  assert.equal(b.sent.some((m) => m.method === 'textDocument/publishDiagnostics'), false, 'a client that left gets nothing');
});

test('the last client\'s leave closes its documents on the server', async (t) => { /* a opens, b joins and leaves without opening → notified has no didClose; then a re-join via another peer c to ask: leave(a) → hive/notified via c shows didClose */ });
```

**Steps:**
- [ ] Add the tests and confirm they fail: the server currently sees two `didOpen`s and a client's version.
- [ ] Wire the arbiter.
- [ ] `pnpm test:affected` green. The existing process and host tests must stay green.
- [ ] Commit: `feat: lsp process arbitrates document sync between its clients`

### Task 3: worker route on the pty socket

**Files:** `src/server-semaphores.ts`, `src/server-pty-socket.ts` (about 165 lines), `src/server.ts` (one line), `test/server-pty-socket.test.ts`, `test/server-semaphores.test.ts`

**Interfaces:**
```ts
// server-semaphores.ts
/** The activity behind a pty (#798's lookup, F5F62API-2): a Worker's runId, a terminal, or a commands stage's pty; undefined for none. */
export function activityOfPty(state: State, ptyId: string): string | undefined;
// ptyOf keeps its signature: const activityId = activityOfPty(state, ptyId); isAgent stays state.workers.some((w) => w.runId === ptyId)

// server-pty-socket.ts
const WORKER_LSP_PATH = /^\/ptys\/([^/]+)\/lsp\/([^/]+)$/;
type Route = { kind: 'pty'; ptyId: string }
  | { kind: 'lsp'; activityId: string; server: string; binary: string }
  | { kind: 'workerLsp'; ptyId: string; server: string; binary: string };
export interface PtySocketDeps { /* ... */ activityOf(ptyId: string): string | undefined } // F5F62API-2: the worker route's pty → activity
```

**`admit` order:**
1. Port bound, else 403.
2. Host, else 403.
3. `route = routeOf(url)`.
4. Origin, unless `route?.kind === 'workerLsp'`.
5. Secret:
   - Worker route: `matchesSecret(secret, typeof req.headers[SECRET_HEADER] === 'string' ? req.headers[SECRET_HEADER] : undefined)`. This is the header only, never the cookie, because without an Origin check the cookie would let another local page in.
   - Every other route: unchanged, using `presentedSecret`.
6. Unknown route: 404.
7. Setup mode: 409.
8. `route.kind === 'lsp' || ptys.has(route.ptyId)`, else 404.

The secret check still runs before any `ptys.has`, so a refused client learns nothing about which ptys exist.

**After the handshake** (extracted as `upgraded(ws, admitted, viewer, deps)` to keep functions short):
```ts
if (admitted.kind === 'workerLsp') {
  const activityId = deps.activityOf(admitted.ptyId);
  if (activityId === undefined) return ws.close(LSP_CLOSE.refused, 'this pty runs no activity');
  return void deps.lsp.attach(ws, activityId, admitted.server, admitted.binary);
}
```

**server.ts:** add `activityOf: (ptyId) => (live === undefined ? undefined : activityOfPty(live.state, ptyId))` to the `attachPtySocket` call at line 1669.

**Tests (`test/server-pty-socket.test.ts`):** `serve()` gains `activityOf?: (ptyId: string) => string | undefined`, defaulting to `(id) => (id === WORKER ? 'local:hive' : undefined)`.
```ts
const WORKER_LSP = `/ptys/${WORKER}/lsp/pyright?bin=pyright-langserver`;
const fromWorker = { [SECRET_HEADER]: SECRET }; // the bridge: no Origin, the header

test('the worker LSP route is admitted without Origin by the secret header and attaches the pty\'s activity; no secret, a wrong one or the cookie alone is 403; an unknown pty is 404 (F5F62API-2)', async (t) => {
  const { port, attached } = await serve(t);
  assert.equal((await dial(port, WORKER_LSP, {})).status, 403);
  assert.equal((await dial(port, WORKER_LSP, { [SECRET_HEADER]: newSecret() })).status, 403);
  assert.equal((await dial(port, WORKER_LSP, { cookie: `${secretCookie(port)}=${SECRET}` })).status, 403, 'a page on another local port carries the cookie');
  assert.equal((await dial(port, WORKER_LSP, { ...fromWorker, host: `evil.example:${port}` })).status, 403);
  assert.equal((await dial(port, `/ptys/other/lsp/pyright?bin=pyright-langserver`, fromWorker)).status, 404);
  assert.equal((await dial(port, `/ptys/${WORKER}/lsp/pyright`, fromWorker)).status, 404, 'no bin');
  const ok = await dial(port, WORKER_LSP, fromWorker);
  assert.equal(ok.status, 101);
  await ok.closed;
  assert.deepEqual(attached, ['local:hive pyright pyright-langserver']);
});

test('a live pty with no activity closes the worker LSP socket with 4400 and never attaches (F5F62API-2)', async (t) => {
  const { port, attached } = await serve(t, { activityOf: () => undefined });
  const ws = await dial(port, WORKER_LSP, fromWorker);
  assert.equal(await ws.closed, 4400);
  assert.deepEqual(attached, []);
});

test('the page\'s LSP route still requires Origin with the secret header (F5F62API-2)', async (t) => {
  const { port } = await serve(t);
  assert.equal((await dial(port, `/activities/a/lsp/pyright?bin=x`, fromWorker)).status, 403);
});
```
`test/server-semaphores.test.ts`: one test of `activityOfPty` covering a worker's runId, a terminal id, a commands-stage pty and an unknown id. Reuse the state fixture the file's acquire tests already build.

**Steps:**
- [ ] Add the tests and confirm they fail (a 404 on the unknown route).
- [ ] Extract `activityOfPty`, add the route, admission and resolution, and wire `server.ts`.
- [ ] `pnpm test:affected` green.
- [ ] Commit: `feat: worker route to the LSP host on the pty socket`

### Task 4: the bridge (`src/lsp-bridge.ts`)

**Files:** `src/daemon-files.ts`, `src/lsp-bridge.ts` (new, under 120 lines), `test/lsp-bridge.test.ts` (new)

**Interfaces:**
```ts
// daemon-files.ts
/** The bare secret out of hive.secret's header line (#467); undefined for anything else. The bridge reads HIVE_SECRET_FILE with it. */
export const secretOfLine = (text: string): string | undefined => SECRET_LINE.exec(text.trim())?.[1];
// readDaemonSecret(home) = secretOfLine(readText(join(home, SECRET_FILE)) ?? '')

// lsp-bridge.ts
export interface BridgeIo { stdin: Readable; stdout: Writable; stderr: Writable }
export const USAGE_EXIT = 2;
/** Claude Code's LSP over stdio to the Hive's LSP host (F5F62API-2); resolves to the exit code. */
export function runBridge(argv: readonly string[], env: NodeJS.ProcessEnv, io: BridgeIo): Promise<number>;
```

**Behaviour:**
- Missing `<server>`, `<binary>`, `HIVE_PORT`, `HIVE_PTY_ID` or `HIVE_SECRET_FILE`: write the usage line to stderr and return 2.
- Unreadable secret file or no valid line in it: write `language server closed: no Hive secret` and return 1.
- Otherwise open `ws://127.0.0.1:${port}/ptys/${enc(pty)}/lsp/${enc(server)}?bin=${enc(binary)}` with `headers: { [SECRET_HEADER]: secret }`.
- On `open`, start reading stdin with `createDecoder`. stdin stays paused and buffered until then, so nothing is sent early. Each decoded message goes out as `ws.send(JSON.stringify(m))`. A recoverable decode error goes to stderr; a fatal one also closes the socket.
- Drop the first message (the hello). Write every later text frame to stdout as `frame(JSON.parse(raw))`.
- stdin `end`: set `isEnded` and `ws.close(1000)`.
- `error`: keep `err.message` (it never contains the header).
- `close(code, reason)`: return 0 if `isEnded` or `code === 1000`, otherwise 1. Unless stdin ended, write `language server closed: <code> <reason || error message>` to stderr.

Main guard. There is no `process.exit`, so the stdout and stderr pipes flush before Node exits:
```ts
if (process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runBridge(process.argv.slice(2), process.env, process);
  process.stdin.destroy(); // the socket is closed: nothing else keeps the loop alive
}
```

**Tests (`test/lsp-bridge.test.ts`):** run in-process with `PassThrough` streams against `new WebSocketServer({ host: '127.0.0.1', port: 0 })`, plus one spawned run of the compiled script.
```ts
const BRIDGE_JS = fileURLToPath(new URL('../src/lsp-bridge.js', import.meta.url));
async function hive(t: TestContext, onConnection: (ws: WebSocket, req: IncomingMessage) => void): Promise<number> { /* listen, t.after(close), return port */ }
async function envFor(t: TestContext, port: number): Promise<{ secret: string; env: NodeJS.ProcessEnv }> {
  const dir = await tempDir(t, 'bridge-');
  const secret = newSecret();
  await writeFile(join(dir, 'hive.secret'), `x-hive-secret: ${secret}\n`);
  return { secret, env: { HIVE_PORT: String(port), HIVE_PTY_ID: 'pty 1', HIVE_SECRET_FILE: join(dir, 'hive.secret') } };
}
const streams = () => { const io = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }; /* collect stdout chunks and stderr text */ return io; };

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

test('a 4404 close exits 1 with the code and reason on stderr, never the secret', async (t) => {
  const port = await hive(t, (ws) => ws.close(4404, 'not installed'));
  const { secret, env } = await envFor(t, port);
  const io = streams();
  assert.equal(await runBridge(['pyright', 'pyright-langserver'], env, io), 1);
  assert.equal(io.errText(), 'language server closed: 4404 not installed\n');
  assert.equal(io.errText().includes(secret), false);
});

test('a refused handshake or no Hive on the port exits 1 with the reason', async (t) => { /* a port whose server was just closed → 1, stderr matches /^language server closed: 1006 .*ECONNREFUSED/ */ });

test('a missing env name or argument exits 2 with the usage line, in process and as the built script', async () => {
  const io = streams();
  assert.equal(await runBridge(['pyright'], { HIVE_PORT: '1', HIVE_PTY_ID: 'p', HIVE_SECRET_FILE: 'f' }, io), USAGE_EXIT);
  assert.match(io.errText(), /^usage: /);
  await assert.rejects(promisify(execFile)(process.execPath, [BRIDGE_JS, 'pyright', 'pyright-langserver'], { env: { PATH: process.env.PATH } }), { code: USAGE_EXIT });
});
```

**Steps:**
- [ ] Write the tests and confirm they fail (missing module).
- [ ] Add `secretOfLine` (the existing `readDaemonSecret` tests must stay green) and implement the bridge.
- [ ] `pnpm test:affected` green.
- [ ] Commit: `feat: stdio to websocket bridge for the workers' language servers`

### Task 5: the plugins run the bridge (`src/worker-lsp.ts`)

**Files:** `src/worker-lsp.ts`, `test/worker-lsp.test.ts`

**Interfaces:**
```ts
/** The built bridge beside this module (F5F62API-2), as bin/hive.js finds dist/. */
export const BRIDGE_JS = fileURLToPath(new URL('./lsp-bridge.js', import.meta.url));
/** ... `bridge` is node and the bridge's script: every entry runs it with its server and binary, the host runs the server. */
export function renderWorkerLsp(config: Pick<Config, 'editor'>, workspace: string, launches: ReadonlyMap<string, Launch>, bridge: Launch): LspFile | undefined;
```

**Changes:**
- In `renderWorkerLsp`, each pair carries `server: found.server.id`. A new entry is `{ command: bridge.command, args: [...bridge.args, server, binary], extensionToLanguage: {} }`. `workerLaunches` is still the check for which binaries are listed (decision 8). The `launch` value is no longer used for the command.
- In `writeOne`, find node once: `const node = await absolute({ command: 'node', args: [] }, path)`. If it is undefined, the workspace gets no plugin (same path as "no servers"). Otherwise render with `{ command: node.command, args: [BRIDGE_JS] }`.
- Header comment: replace "Each worker starts its own processes; nothing is shared with the LSP host" with a line saying each entry runs the bridge to the host (F5F62API-2).

**Tests:**
```ts
const BRIDGE: Launch = { command: '/n/node', args: ['/d/lsp-bridge.js'] };
// renderWorkerLsp tests pass BRIDGE; the typescript entry becomes:
assert.deepEqual(file?.['typescript-language-server'], {
  command: '/n/node', args: ['/d/lsp-bridge.js', 'typescript-language-server', 'typescript-language-server'],
  extensionToLanguage: { /* unchanged */ },
});
assert.deepEqual(file?.clangd.args, ['/d/lsp-bridge.js', 'clangd', 'clangd']);
assert.deepEqual(file?.['vscode-css-language-server'].args, ['/d/lsp-bridge.js', 'vscode-langservers-extracted', 'vscode-css-language-server']);
// "nothing installed" and "everything out of scope" still give undefined

// write test (line 98): env { PATH: NODE_DIR }; .lsp.json is
{ gopls: { command: join(NODE_DIR, basename(process.execPath)), args: [BRIDGE_JS, 'gopls', 'gopls'], extensionToLanguage: { '.go': 'go' } } }
// plus: await access(BRIDGE_JS) — the build emitted the script the entry names

test('a workspace with an installed server but no node on its PATH gets no plugin: the bridge needs node (F5F62API-2)', async (t) => {
  /* gopls installed, env PATH '' → lsp.dir(WORKSPACE) undefined, servers [] */
});
```
The "two writes in flight" and "write fails" tests switch `env: { PATH: '' }` to `{ PATH: NODE_DIR }`. The renderer takes the bridge path as an argument, so the pure tests use literal paths on every OS (the spec's Windows note).

**Steps:**
- [ ] Update the tests and confirm they fail (args still `['--stdio']`).
- [ ] Implement.
- [ ] `pnpm test:affected` green.
- [ ] Commit: `feat: workers' language-server plugins run through the LSP host`

### Task 6: comments, full suite, manual check

**Files:** `src/lsp-host.ts` (header: clients are the page's sockets and the workers' bridges, and the idle stop covers both), `src/server-pty-socket.ts` (header and `admit` comment: the worker route needs Host plus the header secret, no Origin, and why the cookie is refused there).

**Steps:**
- [ ] Update the comments, then `pnpm lint`.
- [ ] Run `pnpm test`, the whole suite as CI runs it, and get it green.
- [ ] Manual check with `pnpm start`:
  1. Open the editor pane on a task's worktree while its worker runs.
  2. The console shows a single run per (worktree, binary), with no worker-started server, and `ps` shows one `tsserver` for that worktree.
  3. Ask Claude Code for a hover or definition and confirm it answers.
  4. Edit a file and confirm Claude Code gets diagnostics.
  5. Stop the worker. The editor's documents stay open and its diagnostics remain.
- [ ] Commit: `docs: lsp host and pty socket comments for worker clients`

## Testing Strategy

- **Unit:** `test/lsp-documents.test.ts` (arbiter, UTF-16 and CRLF edits).
- **Integration:**
  - `test/lsp-process.test.ts`: real stub server, two peers.
  - `test/server-pty-socket.test.ts`: real HTTP server and `ws` client.
  - `test/lsp-bridge.test.ts`: real `ws` server, plus a spawned run of the compiled script.
  - `test/worker-lsp.test.ts`: written plugin files.
- **E2E:** the manual check in Task 6. The repo has no automated E2E for Claude Code's LSP tool.

## Risks & Mitigations

- **Claude Code may not pass its env (`HIVE_*`) to LSP server processes.** The bridge would then exit 2 with a usage line and Claude Code would mark the server failed, with no hang. The Task 6 manual check catches this. If it happens, the fallback is to put the port and pty in `.lsp.json`'s `env`, but the plugin is per workspace while the pty is per run, so that would need a spec change.
- **URI mismatch.** The host's root is the worktree's `realpath`. If Claude Code opens files under a symlinked path, its URIs won't match the server's. Hive worktrees are real paths, so the risk is low; the manual check confirms it.
- **The diagnostics `version` is the host's counter**, not the client's. The page ignores it. If Claude Code drops diagnostics whose version doesn't match its own, they would vanish. The manual check covers this.
- **`lsp-process.ts` growth.** About 15 lines are added, well under 400. If it grows past that, the wiring moves next to the arbiter, as the spec allows.

## Assumptions (settled without the user)

- **A1.** `LspHost.attach` keeps its signature. The spec's "client kind to label the console run's peer joins" is dropped: there is no peer-join line today, nothing reads a kind, and adding it needs a new `LspProcess` method. The `workerLsp` route calls `attach` exactly as the page route does.
- **A2.** The worker route accepts the secret only from the `x-hive-secret` header, never from the cookie (Fact 2).
- **A3.** `node` on the workspace's PATH is now required for any plugin, since every entry runs the bridge. A workspace without node gets none, including for gopls and clangd.
- **A4.** pty→activity uses the full lookup chain (worker runId, terminal, commands-stage pty). A `claude` session started in a terminal also loads the plugin (`server-terminals.ts` passes `lspDir`). A pty that resolves to no activity is closed with 4400 after the handshake, as the spec says.
- **A5.** When the writer closes and several clients remain, the first remaining client in insertion order becomes the writer.
- **A6.** A second client's `didOpen` with a different text sends nothing and does not make that client the writer. Its text takes over only after its own change, or when the writer closes. This follows the spec's test.
- **A7.** Malformed sync notifications are dropped, not forwarded raw.
- **A8.** `didSave` is forwarded unchanged when the sender has the URI open, and dropped otherwise.
- **A9.** A close with 1000 from the host (Hive stopping) exits the bridge with 0, and the reason still goes to stderr. A close after stdin ended exits 0 silently.
- **A10.** No `src/types.ts` change: `LSP_CLOSE` and `LspHello` are reused, and the new route type stays local to `server-pty-socket.ts`.

## Done (mapped to the spec's Done)

- [ ] The worker runs no language server of its own: `.lsp.json` entries are `node <dist/src/lsp-bridge.js> <server> <binary>` (Task 5).
- [ ] The console shows one run per (worktree, binary): the worker attaches to the host's process through `lsp.attach` with the same key (Tasks 3 and 4, manual check in Task 6).
- [ ] Claude Code's LSP tool answers through it: the bridge round-trips frames and drops the hello (Task 4), and request ids are rewritten per peer (unchanged).
- [ ] Claude Code still gets diagnostics after an edit: its changes become full-text `didChange`s and `publishDiagnostics` stays broadcast (Tasks 1 and 2).
- [ ] Closing the worker leaves the editor's documents open and its diagnostics intact: `leave` runs `closeAllOf`, which hands the URI back to the page's text instead of closing it (Tasks 1 and 2).
- [ ] The idle stop covers worker clients: `leave` returns the same peer count to the existing idle timer (unchanged path, Task 2 test).
- [ ] `pnpm test` green (Task 6).
