# Share the Hive's LSP host with the workers — design

Task: F5F62API-2 (follow-up of #803, point 1 of `docs/superpowers/specs/2026-10-08-worker-environment-design.md`).
Extends: the LSP host (#780, `src/lsp-host.ts`, `src/lsp-process.ts`), the workers' language-server plugins (#803, #924,
`src/worker-lsp.ts`), the pty socket (#570, #467, `src/server-pty-socket.ts`). `docs/agent/hive/specs/2026-09-15-agent-hive-design.md` stays
authoritative for anything not overridden here. None of those specs is present in this repository's `design/specs/`; this spec describes
only the delta against the code as it is.

## Problem

Since #803 each worker's Claude Code launches its own language servers from the workspace's `.lsp.json` (one `tsserver` per worker), while
the daemon's LSP host (#780) runs its own process per (activity folder, binary) for the editor pane. When the editor pane is open on a
task's worktree while its worker runs, the same worktree gets two copies of every server. The task asks to let the workers use the host's
processes instead.

## Approach

The task suggested exposing the host through MCP. That needs an LSP client of our own for document sync and drops the diagnostics Claude
Code pushes after each edit. The host already multiplexes several clients onto one process: it rewrites request ids, answers `initialize`
once and broadcasts `publishDiagnostics` to every client. So the workers stay on Claude Code's own LSP tool and only the command in
`.lsp.json` changes. Instead of the server binary, it runs a small **bridge** that speaks LSP over stdio to Claude Code and forwards each
message as one WebSocket frame to the host, on a new worker route of the pty socket. Claude Code keeps its LSP tool and its diagnostics; the
process is the host's, shared with the editor pane on the same worktree and stopped by the host's idle timer.

The one new problem is document sync. With two clients on one process, both `didOpen`, `didChange` and `didClose` the same URI, and today
the host forwards those as they arrive. A worker's `didClose` would then close the editor's document, and their versions would collide. The
host gets a per-URI arbiter (below).

## Closed decisions (assumptions: nobody was available to answer, each was settled from the task and the code)

| # | Decision | Reason |
|---|---|---|
| 1 | A stdio↔WebSocket bridge in `.lsp.json`, not an MCP tool | Keeps Claude Code's LSP tool and its post-edit diagnostics (the cost the task names goes away); no LSP client of our own; the host's multiplexing already exists. |
| 2 | The bridge connects to a new upgrade route `/ptys/:ptyId/lsp/:server?bin=<binary>` on the daemon's port | The worker already has `HIVE_PORT`, `HIVE_PTY_ID` and `HIVE_SECRET_FILE` in its env (`src/spawn.ts`); the pty names the worker, the worker names the activity, so the bridge needs no activity id of its own. |
| 3 | That route is admitted by Host plus the secret header (read from `HIVE_SECRET_FILE`, as the hooks' curl sends it) and a pty that is a live worker's; no Origin check | The bridge is not a page and sends no Origin, the same as the hooks routes; the secret still stops any other local process. The page's `/activities/:id/lsp/...` route keeps its checks unchanged. |
| 4 | The daemon maps the pty to its activity with the lookup the `x-hive-pty` hooks already use (`src/server-semaphores.ts`), then calls the existing `lsp.attach(socket, activityId, server, binary)` | One resolution path (scope, install, machine, folder) for the page and the worker; the same close codes (`LSP_CLOSE`). |
| 5 | The bridge is `src/lsp-bridge.ts`, compiled to `dist/src/lsp-bridge.js` and run by the absolute `node` that `absolute()` already finds on the workspace's PATH; `.lsp.json` gets `command: <node>`, `args: [<bridge.js>, <server>, <binary>]` | Node is already required on PATH for the npm servers; no new runtime dependency (the `ws` client is already a dependency of the daemon); `extensionToLanguage` stays as `renderWorkerLsp` builds it. |
| 6 | The bridge swallows the host's first frame (`LspHello`) and uses `src/lsp-framing.ts` for stdio | The hello is for the page (root, console run); Claude Code expects plain LSP. Reusing the framing keeps one decoder. |
| 7 | When the socket closes or never opens (Hive down, server out of scope, not installed: 4403/4404/4400), the bridge writes the reason to stderr and exits non-zero | Claude Code then treats the server as failed, as it does today for a missing binary; no silent hang. |
| 8 | `renderWorkerLsp` only lists a server the host could run (`workerLaunches` stays the check), but the entry points at the bridge | A workspace with no installed server still gets no plugin; `run.spawned`'s `lsp_servers` keeps its meaning. |
| 9 | The checkers' servers (#782) stay out of the workers' plugin, as today | Claude Code takes the first server that claims an extension (#803's reason holds). |
| 10 | Document sync is arbitrated per URI in the host: the server sees one document per URI, opened on the first client's `didOpen` and closed on the last client's `didClose`; between them the server's text is that of the **last client that changed it** | The worker writes files and the user types in the editor; whoever wrote last is what the next diagnostics should describe. The rule needs no priority between client kinds. |
| 11 | To hand a URI over, the host keeps each client's current text per open URI (applying full and incremental `contentChanges` itself) and sends the server a full-text `didChange` with its own version counter | The server must not see two clients' versions; when the last writer closes, the host can switch the server to the remaining client's text without asking for it. |
| 12 | A request from a client whose text differs from the server's for that URI is forwarded unchanged | Positions may be slightly off until that client writes again; rewriting positions is not worth it for a short-lived divergence. |
| 13 | `publishDiagnostics` stays broadcast to every client of the process | Claude Code filters by its open files; the editor already shows only its own. |
| 14 | No Settings switch; the bridge replaces the direct command for every workspace | The task opens only once the memory cost is measured; taking it means it was. A switch would be a new `Config` key for one value that never changes (YAGNI). |
| 15 | Codex and Copilot are unchanged (`lspPlugin` returns `[]` for them) | They have no LSP plugin today (#873, #924). |
| 16 | The host's idle stop (`LSP_IDLE_MS`) also covers worker clients | A worker that ends leaves the process to the editor, or to the timer when nobody else uses it. |

## Behaviour per file

- `src/lsp-bridge.ts` (new, < 120 lines). Reads `HIVE_PORT`, `HIVE_PTY_ID`, `HIVE_SECRET_FILE` and argv `<server> <binary>`; exits 2 with a
  usage line on stderr when one is missing. Opens `ws://127.0.0.1:<port>/ptys/<pty>/lsp/<server>?bin=<binary>` with the secret header, never
  through a proxy. Drops the first frame (hello). Decodes stdin with `createDecoder` and sends each message as one text frame; writes each
  frame received as `frame(message)` to stdout. On socket close it writes `language server closed: <code> <reason>` to stderr and exits 1
  (0 for 1000); on stdin end it closes the socket and exits 0. The secret is never in argv nor in a log line.
- `src/server-pty-socket.ts`. A third route kind, `{ kind: 'workerLsp', ptyId, server, binary }`, for
  `/ptys/:id/lsp/:server?bin=`. `admit` branches before the Origin check: for this route it checks Host and the secret, and that
  `ptys.has(ptyId)`. After the handshake it resolves the pty's activity (decision 4) and calls `lsp.attach` with a `kind: 'worker'` client;
  an unresolvable pty closes with `LSP_CLOSE.refused`.
- `src/lsp-documents.ts` (new, pure, < 150 lines). The arbiter of decisions 10 and 11: given the current per-URI state and one client's
  sync notification, it returns the new state and the notifications to write to the server. It also applies `contentChanges` (full, or
  ranges in UTF-16 line/character offsets) to a text. No I/O, no mutation: it returns new state.
- `src/lsp-process.ts`. `notifyFromPeer` passes `textDocument/didOpen`, `didChange`, `didSave` and `didClose` through the arbiter instead
  of writing them; `leave(peer)` runs the arbiter's close for every URI that peer still had open. The rest is unchanged. If the file
  passes 400 lines, the arbiter wiring moves next to the arbiter.
- `src/worker-lsp.ts`. `workerLaunches` keeps checking that each binary could run (`hiveLaunch`); `renderWorkerLsp` gets a bridge launch
  per entry: `{ command: <absolute node>, args: [<bridge.js>, <server.id>, <binary>] }`. The header comment drops "nothing is shared with
  the LSP host". The bridge's path is resolved from the module's own URL, as `bin/hive.js` resolves `dist/`.
- `src/lsp-host.ts`. `attach` takes the client kind only to label the console run's peer joins; resolution is unchanged.

No change to `src/types.ts` beyond what the route needs (none expected: `LSP_CLOSE` and `LspHello` are reused), no change to the reducer,
no UI change and so no new UI string.

## Tests

- `test/lsp-documents.test.ts`: first `didOpen` forwards, a second client's `didOpen` of the same URI forwards nothing; a change from either
  client becomes a full-text `didChange` with the host's version; incremental changes applied across lines and with UTF-16 surrogate
  pairs; the last writer's `didClose` with another client open sends the other's text, not a `didClose`; the last `didClose` closes.
- `test/lsp-process.test.ts`: two peers on one fake server: `leave` of one keeps the document open for the other; diagnostics reach both.
- `test/lsp-bridge.test.ts`: against a local `ws` server: the hello is dropped, stdio framing round-trips, a 4404 close exits 1 with the
  reason on stderr, a missing env name exits 2; the secret header is sent and never printed.
- `test/server-pty-socket.test.ts`: the worker route is admitted without Origin with the secret, refused without it (403), refused for an
  unknown pty (404); the page's LSP route still requires Origin.
- `test/worker-lsp.test.ts`: the rendered entries point at node and the bridge with server and binary; a workspace without servers still
  writes no plugin.
- The Windows lane: the bridge's path goes through `path` for the platform the test passes; nothing POSIX-only is expected.

## Out of scope

Sharing one process between different worktrees (each worktree is its own root, so parallel workers still have one server each); an MCP
tool over the host; the checkers' servers for workers; a Settings switch.

## Done

A worker on a task whose worktree is open in the editor pane runs no language server of its own: the console shows one run per (worktree,
binary), Claude Code's LSP tool answers through it, Claude Code still gets diagnostics after an edit, and closing the worker leaves the
editor's documents open and its diagnostics intact.
