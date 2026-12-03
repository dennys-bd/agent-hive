# The checkers' language servers for the workers — design

Task: F5F62API-1 (follow-up of #803, point 1 of `2026-10-08-worker-environment-design.md`).
Extends: the worker language servers of #803 (`src/worker-lsp.ts`), the per-agent plugin files of #924, the checkers of #782
(`src/checkers.ts`, `src/lsp-host.ts`). `2026-09-15-agent-hive-design.md` stays authoritative for everything not overridden here. None of
those specs are in `design/specs/` of this checkout; this spec describes only the delta against the code as it is.

## Problem

#803 writes, per workspace, a Claude plugin whose `.lsp.json` holds one entry per catalog language-server binary, each claiming that
language's extensions. The servers of the five language-server checkers of #782 (biome, eslint, oxlint, ruff, tflint) are left out
(`LANGUAGE_SERVERS`, `src/worker-lsp.ts:58`) because Claude Code starts only the first server that claims an extension: a checker on
`.ts` would shadow `typescript-language-server`, or be shadowed by it. A worker therefore never sees a lint finding until CI or the
human's editor shows it.

## The approach: one multiplexing server per entry

Claude Code is not going to grow several servers per extension on our schedule, so the Hive gives it one server per extension that is
itself several: the **LSP mux**, a small Node program shipped with the Hive. When at least one checker applies to an entry of a
workspace's `.lsp.json`, that entry's command becomes the mux instead of the language's server; the mux starts the language's server
(the *primary*) and each applicable checker server (the *secondaries*) as its own children, speaks LSP to all of them over stdio, and
hands Claude Code one stream whose `textDocument/publishDiagnostics` are the union of everyone's.

Rejected alternatives:

- **Wait for several servers per extension in Claude Code.** Not in our hands; the task asks for another way meanwhile. When Claude Code
  ships it, the mux is removed and the checkers become plain entries (one change in `renderWorkerLsp`).
- **Deliver diagnostics through a PostToolUse hook answer.** The daemon would have to run an LSP client per worker worktree, open the
  edited file, wait an unbounded time for a push, and squeeze the result into the hook's reply; diagnostics would also miss the LSP tool's
  own flow (Claude Code already shows a server's diagnostics after an edit). More code, worse result.
- **Give the checkers their own extensions** (e.g. eslint on `.ts` only, the language server on the rest). Loses the language's server
  where it matters most.

## Closed decisions

| # | Decision | Reason |
|---|---|---|
| 1 | Deliver the checkers through a Hive-owned LSP multiplexer registered as the `.lsp.json` entry, not through hooks. | See "Rejected alternatives": it reuses Claude Code's own diagnostics path and needs no daemon-side client. |
| 2 | Checkers in scope: the five language-server checkers biome, eslint, oxlint, ruff, tflint. `dart` is excluded: its checker server *is* the dart language's server, already an entry. The command-line checkers (tsc, mypy, …) are out of scope. | The task names exactly these five. The CLI checkers run on save in the editor and have no server; delivering them is another task. |
| 3 | A checker joins an entry when it covers one of that entry's languages (`def.languages`) and `checkerOn(config.editor, language, id, workspace)` holds. biome therefore joins the typescript entry and each of web's three entries. | Same switch and workspace scope as the editor (#782), so Settings means the same thing for humans and workers. |
| 4 | An entry with no checker stays exactly as #803 writes it: no mux. | No cost and no new failure mode for a workspace without checkers. |
| 5 | The mux is `src/lsp-mux.ts` (pure logic: routing, merging) plus `src/lsp-mux-main.ts` (the entry: argv, stdio, children). It reuses `src/lsp-framing.ts` (`frame`, `createDecoder`). No new runtime dependency. | One program, testable without processes. |
| 6 | The entry runs `process.execPath` (resolved when the plugin is written) on the compiled `lsp-mux-main.js` with `ELECTRON_RUN_AS_NODE=1` in the entry's `env`, and one argument: the path of a mux manifest written beside `.lsp.json`. `LspServerEntry` (`src/agents/runner.ts:46`) gains an optional `env: Record<string, string>`. | Same way the daemon and the benchmark browser run Node scripts under Electron (`src/daemon.ts:169`). Not a type in `src/types.ts`. |
| 7 | The manifest, `mux-<binary>.json` in the workspace's plugin folder, holds the primary's `{command, args}` and, per checker, `{id, command, args, project, configuration?}`: `command/args` are the Hive's install launch (`hiveLaunch`, made absolute as today), `project` the checker's `project` candidates when `launchesProject`, `configuration` eslint's settings (`eslintSettings`, moved from `lsp-host.ts` to `checkers.ts` to be shared). The checker's `LanguageChecker.args` are appended after the server's own args. | The workspace plugin is shared by all its worktrees, but a project copy lives in each worktree: the mux resolves it at start against its cwd (the worker's worktree), first candidate that exists wins, else the Hive's launch. Mirrors what `lsp-host.ts` does for the editor. |
| 8 | A checker whose server the Hive has not installed and that has no project candidates is left out of the manifest; one whose project copy is missing at start and that has no Hive launch is skipped with one stderr line. | A worker must never lose the language's server because a linter is absent. |
| 9 | Routing: every client request goes to the primary only and its answer back. `initialize` goes to the primary; the mux initializes each secondary itself with the same `rootUri`/`workspaceFolders` and the client's capabilities minus `textDocument.diagnostic` (so they push), then `initialized`. Notifications `textDocument/didOpen|didChange|didSave|didClose` and `workspace/didChangeWatchedFiles|didChangeConfiguration` go to all; a secondary still initializing gets them queued. `shutdown`/`exit` go to all; the mux exits after the primary. | Hover, definition, references stay the language's; only diagnostics need the checkers. |
| 10 | The mux answers `initialize` with the primary's result, its `textDocumentSync` forced to Full (open/close on, change = 1, save on), and so every process gets full-text changes. | A full-content change event is valid for any server, so no per-server sync translation or document mirror is needed. |
| 11 | Requests a secondary makes are answered by the mux: `workspace/configuration` with the manifest's `configuration` (eslint) or `null` per item; `client/registerCapability`, `window/workDoneProgress/create` and anything else with `null`. Its notifications other than `publishDiagnostics` are dropped. The primary's requests and notifications pass through to the client unchanged. | The client must see one server; secondaries must never block on an unanswered request. Same answers `lsp-process.ts` gives. |
| 12 | Diagnostics: the mux keeps the latest list per (uri, process) and on every push publishes, for that uri, the primary's list followed by each secondary's in manifest order, each diagnostic keeping its own `source` (set to the checker id when the server left it empty). `version` is the primary's last for that uri, else omitted. | The worker can tell a type error from a lint rule. |
| 13 | A secondary that exits or whose stream breaks is dropped: its diagnostics are cleared (a fresh publish per uri it had) and one line goes to stderr. It is not restarted. The primary's exit ends the mux with the primary's code, killing the secondaries. | Claude Code restarts the entry as it would the plain server; a crashing linter does not cost the session its language server. |
| 14 | `run.spawned`'s `lsp_servers` (`runLspServers`, `WorkerLsp.servers`) lists the entries as today plus each attached checker as `<binary>+<checker>`. | The run log shows which checkers a worker had, without a new event. |
| 15 | Only Claude's runner gets the mux: Codex and Copilot write no LSP plugin today (`lspPlugin: () => []`) and WSL distros have none (#944). | No change to them. |
| 16 | The plugin is rewritten on today's triggers (boot, Settings save, a server install settling); a checker toggle is a Settings save. | `settles` already covers the checkers' servers, which are `kind: 'server'` installs. |

## Behaviour per file

- `src/worker-lsp.ts`
  - `workerLaunches` also resolves the checkers' server binaries (`CHECKERS` with `kind: 'lsp'` minus dart), keyed `<server>/<binary>`.
  - `renderWorkerLsp` keeps building the plain entries, then for each entry collects the applicable checkers (decision 3). For an entry
    with checkers it returns the mux entry (decision 6) and that entry's manifest (decision 7). Its return becomes
    `{ servers: LspFile; manifests: Record<string, MuxManifest> } | undefined`, still pure. The comment at line 58 says why the mux exists.
  - `writeOne` writes the manifests with `put` next to the runner's files and removes `mux-*.json` files of entries that lost their checkers.
  - The checker collection goes into `src/worker-lsp-checkers.ts` if `worker-lsp.ts` would pass 400 lines.
- `src/lsp-mux.ts` — pure: `createMux({ send(index, message), toClient(message), log })` with `fromClient(message)`,
  `fromProcess(index, message)`, `gone(index)`; holds the ids of the requests it originates, the diagnostics table and the initialization
  queue. No I/O.
- `src/lsp-mux-main.ts` — reads and validates the manifest (refuses unknown shapes, exits non-zero with one stderr line), resolves each
  checker's project copy against `process.cwd()`, spawns each child with an argv (no shell), wires stdio through `createDecoder`/`frame`,
  and forwards the children's stderr to its own, each line prefixed with the process's name.
- `src/agents/runner.ts` — `LspServerEntry.env?`.
- `src/checkers.ts` — receives `eslintSettings` from `src/lsp-host.ts` (which imports it back).
- Packaging: `lsp-mux-main.js` ships in the compiled output beside `run.js`; its path is resolved with
  `fileURLToPath(new URL('./lsp-mux-main.js', import.meta.url))`, as `RUN_JS` is.

## Tests

- `test/lsp-mux.test.ts`: a request goes to the primary only and its answer back; `initialize` result has Full sync; secondaries initialized
  with the root and without pull diagnostics; notifications reach every process, queued for one still initializing; the merged publish
  keeps sources and order; empty `source` filled; secondary requests answered (eslint configuration, null otherwise); a gone secondary
  clears its diagnostics; the primary gone ends the mux.
- `test/worker-lsp.test.ts`: no checker → entries unchanged, no manifest; eslint on for typescript → the typescript entry is the mux with
  `ELECTRON_RUN_AS_NODE`, its manifest has eslint with settings and no `project`; biome attaches to the web entries; a checker off, or out
  of the workspace's scope, is absent; a checker not installed and without project candidates is absent; extra args appended;
  `servers()` lists `<binary>+<checker>`; a stale manifest is removed.
- `test/lsp-mux-main.test.ts`: one end-to-end run with two fake servers (small Node scripts in the test's temp folder) checking the merged
  publish and project-copy resolution; passes on the Windows lane (no POSIX-only step).

## Assumptions

Nobody was available for questions; each of these was settled from the task and the code.

- Claude Code's `.lsp.json` honours an entry's `env` and surfaces pushed `publishDiagnostics` to the model after an edit (it does for the
  #803 servers). The plan's first task checks `env` against the installed Claude Code; if it is not honoured, the fallback runs the mux
  with the absolute `node` that `findOnPath` finds (as the npm servers already require) instead of `process.execPath`.
- Checker servers push diagnostics when the client does not advertise pull diagnostics (true for biome, eslint, oxlint, ruff, tflint).
- The Full-sync override costs nothing noticeable: worker edits are whole-file writes, and documents are small.
- The CLI checkers stay out; a later task can feed them through the mux as pseudo-servers.
- No UI change: Settings' checker switches already drive this; no new copy, so no i18n strings.

## Done

A worker's session in a workspace where eslint (or biome, oxlint, ruff, tflint) is on and available sees that checker's findings as
diagnostics after editing a file of its language, alongside the language server's, and still gets hover and definition from the
language's server. A workspace without checkers gets exactly today's `.lsp.json`.
