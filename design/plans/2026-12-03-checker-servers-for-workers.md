# Implementation Plan: The checkers' language servers for the workers (F5F62API-1)

**Goal.** A worker's Claude session gets the diagnostics of the five language-server checkers (biome, eslint, oxlint, ruff, tflint) alongside the language server's own. Each checker is attached through a Hive-owned LSP multiplexer that replaces the `.lsp.json` entry of every language the checker covers. Hover, definition and every other request stay the language server's.

**Architecture.** `renderWorkerLsp` keeps building today's plain entries. For each entry with at least one applicable checker, it returns a mux entry and that entry's manifest:

- The mux entry is `process.execPath` + `lsp-mux-main.js` + the manifest path, with `env: { ELECTRON_RUN_AS_NODE: '1' }`.
- The manifest is `mux-<binary>.json`.

The mux process reads its manifest, resolves each checker's project copy against its cwd (the worker's worktree) and spawns the primary and the secondaries with argv. It then drives a pure core, `createMux`. The core routes requests to the primary, fans out document notifications, initializes the secondaries itself, answers the secondaries' requests and merges `publishDiagnostics`.

**Tech Stack.** Node 24, TypeScript strict, ESM. It reuses `src/lsp-framing.ts` (`frame`, `createDecoder`), `src/exec-path.ts` (`resolveExec`), `src/formatter-detect.ts` (`findCandidate`), `src/host-fs.ts` (`HOST`) and `src/kill-tree.ts` (`treeSpawnOptions`, `killTree`). The manifest is validated with `zod`, which is already a runtime dependency. Tests use `node:test` + `node:assert/strict`.

**Spec.** `design/specs/2026-12-03-checker-servers-for-workers-design.md`

---

## Global Constraints

- Node 24, pnpm, TypeScript `strict`. No `any` is introduced.
- ESM: every relative import ends in `.js`.
- Processes start with `spawn`/`execFile` and argv arrays only, never a shell string. The mux spawns through `resolveExec` (win32 `.cmd` goes through the existing cmd.exe runner). No new deliberate shell string.
- No new runtime dependency (`zod` is already in `dependencies`).
- No token, absolute home path or account name in code, tests or log lines. The mux's stderr lines never print a command line or args, because a checker's extra args may hold a token (see the `lsp-host.ts` comment at `shown`).
- Files stay under 400 lines and functions under 50 lines. Comments say why, not what, in English.
- The reducer is untouched.
- Conventional commits (`<type>: <description>`), with no `Co-Authored-By` and no `Claude-Session` trailer.
- `pnpm test:affected` must be green before each commit. CI runs the whole suite.
- Tests use `node:test` + `node:assert/strict`, one file per module.
- The Windows lane must pass. No new test is POSIX-only. Where a test needs an executable project copy, it writes a `#!/bin/sh` shim on POSIX and a `.cmd` on win32 (as `test/lsp-process.test.ts` does).
- No UI change, so no i18n strings.
- To run a single test file locally: `pnpm exec tsc && node --test dist/test/<name>.test.js` (tsc compiles `src/` and `test/` into `dist/`).

---

## File map

| File | Create/Modify | Responsibility |
|---|---|---|
| `src/agents/runner.ts` | Modify | `LspServerEntry.env?: Record<string, string>` |
| `src/lsp-answers.ts` | Create | What the Hive answers a server's own requests: `answerServerRequest` (moved from `lsp-process.ts`'s `hostAnswer`), `eslintSettings` (moved from `lsp-host.ts`), `configurationOf(checker, root)` |
| `src/checkers.ts` | Modify | `checkerArgs(editor, def)`: a checker's extra args (moved from `lsp-host.ts`'s `extraArgs`); stays free of node imports |
| `src/lsp-host.ts` | Modify | Uses `checkerArgs`, `configurationOf` |
| `src/lsp-process.ts` | Modify | Uses `answerServerRequest` |
| `src/lsp-mux-manifest.ts` | Create | `MuxManifest` types, `parseManifest` (zod, strict), `muxManifestName`, `LSP_MUX_JS` |
| `src/lsp-mux.ts` | Create | Pure core: `fullSync`, `secondaryInit`, `mergeDiagnostics`, `createMux` (class `Multiplexer`) |
| `src/lsp-mux-main.ts` | Create | The mux process: manifest, project-copy resolution, children, stdio wiring, exit |
| `src/worker-lsp.ts` | Modify | Checker servers in `workerLaunches`; checker attachment and manifests in `renderWorkerLsp`; `serverNames`; `writeOne` writes and removes manifests |
| `test/agents/claude-home.test.ts` | Modify | `.lsp.json` keeps `env` |
| `test/lsp-answers.test.ts` | Create | Shared answers |
| `test/checkers.test.ts` | Modify | `checkerArgs` |
| `test/lsp-mux-manifest.test.ts` | Create | Manifest validation |
| `test/lsp-mux.test.ts` | Create | Pure core |
| `test/lsp-mux-main.test.ts` | Create | End-to-end with fake Node servers, packaging check |
| `test/worker-lsp.test.ts` | Modify | Attachment, manifests, names, stale removal; existing expectations adjusted |

---

## Task 1: `env` on a worker's language-server entry, and checking that Claude Code honours it

**Files:** `src/agents/runner.ts`, `test/agents/claude-home.test.ts`

- [ ] **Write the failing test** (append to `test/agents/claude-home.test.ts`, importing `claudeLspPlugin`):

```ts
import { claudeLspPlugin, claudeMcpConfig, renderMcpConfig } from '../../src/agents/claude-home.js';
import type { LspServers } from '../../src/agents/runner.js';

test('the language-server plugin keeps an entry\'s env, which the LSP mux runs under (F5F62API-1)', () => {
  const servers: LspServers = {
    'typescript-language-server': {
      command: '/n/node', args: ['/m/lsp-mux-main.js', '/h/lsp/hive/mux-typescript-language-server.json'],
      env: { ELECTRON_RUN_AS_NODE: '1' }, extensionToLanguage: { '.ts': 'typescript' },
    },
  };
  const file = claudeLspPlugin(servers).find((f) => f.path === '.lsp.json');
  assert.deepEqual(JSON.parse(file?.content ?? '{}'), servers);
});
```

- [ ] **Run it and see it fail:** `pnpm exec tsc`. Expect `TS2353: Object literal may only specify known properties, and 'env' does not exist in type 'LspServerEntry'`.
- [ ] **Implement:** in `src/agents/runner.ts`:

```ts
/** One server of a workspace's language-server plugin (#803), the entry its file lists per server binary. env: what the process adds to
 * Claude Code's own environment (F5F62API-1: the LSP mux runs under Electron's execPath as plain Node). */
export interface LspServerEntry { command: string; args: string[]; env?: Record<string, string>; extensionToLanguage: Record<string, string> }
```

- [ ] **Manual check against the installed Claude Code** (scratchpad only, nothing committed):
  1. Create `<scratch>/probe/server.mjs`. It writes `JSON.stringify({ probe: process.env.HIVE_LSP_PROBE, hasPath: process.env.PATH !== undefined })` to `argv[2]`, then runs `await import('<repo>/test/fixtures/lsp-stub.mjs')` so it behaves as a server.
  2. Create `<scratch>/probe/plugin/.claude-plugin/plugin.json` (`{"name":"probe-lsp"}`) and `.lsp.json` with one entry `probe`. Its `command` is the absolute node path copied into a folder whose name holds a space (`<scratch>/with space/node`). Its `args` are `[server.mjs, <scratch>/probe/out.json]`, plus `env: { HIVE_LSP_PROBE: '1' }` and `extensionToLanguage: { '.probe': 'plaintext' }`.
  3. In a temp folder holding `x.probe`, run `claude --plugin-dir <scratch>/probe/plugin -p "Use the LSP tool to hover line 1 of x.probe"`.
  4. Expect `out.json` to read `{"probe":"1","hasPath":true}`. Write the result in the PR body.
  5. If `env` is not honoured, or an absolute command with a space is refused, apply the fallback in Task 8. `MUX_RUNTIME` becomes `{ command: <absolute node from findOnPath(HOST.fs, 'node', path)> }` with no `env`, and an entry whose PATH has no node stays plain.
- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/agents/claude-home.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: let a worker's language-server entry carry its env"`

---

## Task 2: Share the host's answers and a checker's extra args

**Files:** create `src/lsp-answers.ts`, `test/lsp-answers.test.ts`. Modify `src/lsp-process.ts`, `src/lsp-host.ts`, `src/checkers.ts`, `test/checkers.test.ts`.

- [ ] **Write the failing tests.** `test/lsp-answers.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerServerRequest, configurationOf, eslintSettings } from '../src/lsp-answers.js';
import { fileUri } from '../src/lsp-uri.js';

test('eslintSettings: validate on, run on type, the root as working directory and workspace folder (#782)', () => {
  const settings = eslintSettings('/w/repo');
  assert.deepEqual([settings.validate, settings.run, settings.workingDirectory, settings.workspaceFolder], ['on', 'onType', { directory: '/w/repo' }, { uri: fileUri('/w/repo'), name: 'repo' }]);
});

test('configurationOf: eslint gets its settings, every other checker none (F5F62API-1)', () => {
  assert.deepEqual(configurationOf('eslint', '/w/repo'), eslintSettings('/w/repo'));
  for (const id of ['biome', 'oxlint', 'ruff', 'tflint']) assert.equal(configurationOf(id, '/w/repo'), undefined, id);
});

test('answerServerRequest answers what the host always answered: configuration per item, null for registrations and progress, the root as folder, no edit, method not found otherwise (#780)', () => {
  assert.deepEqual(answerServerRequest(1, 'workspace/configuration', { items: [{}, {}] }, '/w/r', { a: 1 }), { id: 1, result: [{ a: 1 }, { a: 1 }] });
  assert.deepEqual(answerServerRequest(2, 'workspace/configuration', { items: [{}] }, '/w/r'), { id: 2, result: [null] });
  for (const method of ['client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create', 'window/showMessageRequest']) {
    assert.deepEqual(answerServerRequest('s', method, {}, '/w/r'), { id: 's', result: null }, method);
  }
  assert.deepEqual(answerServerRequest(3, 'workspace/workspaceFolders', null, '/w/r'), { id: 3, result: [{ uri: fileUri('/w/r'), name: 'r' }] });
  assert.deepEqual(answerServerRequest(4, 'workspace/applyEdit', {}, '/w/r'), { id: 4, result: { applied: false } });
  assert.deepEqual(answerServerRequest(5, 'x/y', {}, '/w/r'), { id: 5, error: { code: -32601, message: 'x/y is not handled by the Hive' } });
});
```

  In `test/checkers.test.ts`:

```ts
test('checkerArgs: the first of a checker\'s languages that sets extra args gives them; none is [] (#782)', () => {
  const biome = checkerDef('biome') as LspCheckerDef;
  const on = (args: string[]) => ({ enabled: true, args, workspaces: 'all' as const });
  assert.deepEqual(checkerArgs({ ...EDITOR_DEFAULTS, languages: {} }, biome), []);
  assert.deepEqual(checkerArgs({ ...EDITOR_DEFAULTS, languages: { typescript: { checkers: { biome: on([]) } }, web: { checkers: { biome: on(['--x']) } } } }, biome), ['--x']);
});
```

- [ ] **Run and see them fail:** `pnpm exec tsc` reports `TS2307: Cannot find module '../src/lsp-answers.js'` and `checkerArgs` not exported.
- [ ] **Implement.**
  - `src/lsp-answers.ts`. The header comment says why it exists: the answers the editor's host and the workers' mux give a server, in one place.

```ts
import { basename } from 'node:path';
import { fileUri } from './lsp-uri.js';
type Id = string | number;
const METHOD_NOT_FOUND = -32601;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// eslint's server asks its settings and validates nothing without them (#782): validate on, run on type, the root as the working directory
export const eslintSettings = (root: string): Record<string, unknown> => ({ /* body moved verbatim from lsp-host.ts:74-79 */ });

/** What a checker's server gets for each workspace/configuration item (#782): eslint its settings, any other nothing. */
export const configurationOf = (checker: string, root: string): unknown => (checker === 'eslint' ? eslintSettings(root) : undefined);

/** The answer to a request a server makes itself (#780): every server runs on its defaults and reads the project's config files. */
export function answerServerRequest(id: Id, method: string, params: unknown, root: string, configuration: unknown = null):
  { id: Id; result: unknown } | { id: Id; error: { code: number; message: string } } { /* hostAnswer's switch, moved; default → error */ }
```

  - `src/lsp-process.ts`: delete `hostAnswer` and `METHOD_NOT_FOUND`. `serverRequest` becomes `this.write(answerServerRequest(id, method, params, this.spec.root, this.spec.configuration))`.
  - `src/lsp-host.ts`: delete `eslintSettings` and `extraArgs`. Use `checker === undefined ? [] : checkerArgs(live.config.editor, checker)`, then `const configuration = configurationOf(id, root); const settings = configuration === undefined ? {} : { configuration };`.
  - `src/checkers.ts` (no node import is added):

```ts
/** A checker's extra args (#782): one process serves all its languages, so the first of them that sets some gives them. */
export const checkerArgs = (editor: EditorConfig, def: LspCheckerDef): string[] =>
  def.languages.map((l) => editor.languages[l]?.checkers?.[def.id]?.args).find((args) => args !== undefined && args.length > 0) ?? [];
```

- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/lsp-answers.test.js dist/test/checkers.test.js dist/test/lsp-process.test.js dist/test/lsp-host.test.js`. The existing eslint-settings test in `lsp-host.test.ts` must stay green unchanged.
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "refactor: share the host's server answers and a checker's extra args"`

---

## Task 3: The mux manifest

**Files:** create `src/lsp-mux-manifest.ts`, `test/lsp-mux-manifest.test.ts`

- [ ] **Write the failing test:**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { muxManifestName, parseManifest } from '../src/lsp-mux-manifest.js';

const GOOD = {
  primary: { command: '/n/node', args: ['/s/tsserver.js', '--stdio'] },
  checkers: [
    { id: 'eslint', hive: { command: '/n/node', args: ['/s/eslint.js', '--stdio'] } },
    { id: 'biome', project: { candidates: ['node_modules/.bin/biome'], args: ['lsp-proxy'] } },
  ],
};

test('parseManifest reads what renderWorkerLsp writes (F5F62API-1)', () => {
  assert.deepEqual(parseManifest(JSON.stringify(GOOD)), GOOD);
});

test('parseManifest refuses text that is not JSON, an unknown key, a checker with nothing to launch, no checker and a bad id, naming no value (F5F62API-1)', () => {
  const bad = [
    'not json',
    JSON.stringify({ ...GOOD, extra: 1 }),
    JSON.stringify({ ...GOOD, checkers: [{ id: 'eslint' }] }),
    JSON.stringify({ ...GOOD, checkers: [] }),
    JSON.stringify({ ...GOOD, checkers: [{ id: '../x', hive: GOOD.primary }] }),
    JSON.stringify({ ...GOOD, primary: { command: '', args: [] } }),
  ];
  for (const text of bad) {
    const parsed = parseManifest(text);
    assert.ok('failure' in parsed, text);
    assert.equal(parsed.failure.includes('/n/node'), false, 'no command in the line');
  }
});

test('muxManifestName names the file after the entry\'s binary (F5F62API-1)', () => {
  assert.equal(muxManifestName('typescript-language-server'), 'mux-typescript-language-server.json');
});
```

- [ ] **Run and see it fail:** `pnpm exec tsc` reports `TS2307` for `../src/lsp-mux-manifest.js`.
- [ ] **Implement** `src/lsp-mux-manifest.ts`:

```ts
// The LSP mux's manifest (F5F62API-1): written beside a workspace's .lsp.json by worker-lsp.ts, read by lsp-mux-main.ts at every start.
// Strict: the same build writes and reads it, and a shape the mux does not know must never start half a mux.
import { z } from 'zod';

const launch = z.strictObject({ command: z.string().min(1), args: z.array(z.string()) });
const checker = z.strictObject({
  id: z.string().regex(/^[a-z][a-z-]*$/),
  hive: launch.optional(), // the Hive's install, absolute, extra args appended
  project: z.strictObject({ candidates: z.array(z.string().min(1)).min(1), args: z.array(z.string()) }).optional(), // the worktree's own copy
}).refine((c) => c.hive !== undefined || c.project !== undefined);
const manifest = z.strictObject({ primary: launch, checkers: z.array(checker).min(1) });

export type MuxLaunch = z.infer<typeof launch>;
export type MuxChecker = z.infer<typeof checker>;
export type MuxManifest = z.infer<typeof manifest>;

export const muxManifestName = (binary: string): string => `mux-${binary}.json`;

/** The manifest, or one line saying why not; the line names a field's path, never a value. */
export function parseManifest(text: string): MuxManifest | { failure: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { failure: 'the manifest is not JSON' }; }
  const parsed = manifest.safeParse(raw);
  return parsed.success ? parsed.data : { failure: `the manifest is not one the mux reads (${parsed.error.issues[0]?.path.join('.') ?? 'root'})` };
}
```

- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/lsp-mux-manifest.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: add the LSP mux's manifest"`

---

## Task 4: The mux's pure helpers: Full sync, a secondary's initialize, merged diagnostics

**Files:** create `src/lsp-mux.ts`, `test/lsp-mux.test.ts`

- [ ] **Write the failing tests:**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullSync, mergeDiagnostics, secondaryInit } from '../src/lsp-mux.js';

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
```

- [ ] **Run and see it fail:** `pnpm exec tsc` reports `TS2307` for `../src/lsp-mux.js`.
- [ ] **Implement** the top of `src/lsp-mux.ts`. Header comment: Claude Code starts one server per extension, so the checkers ride behind the language's server; this module is pure and `lsp-mux-main.ts` owns processes and streams.

```ts
export const PRIMARY = 0;
const FULL = 1; // TextDocumentSyncKind.Full: a full-text change is valid for every server, so no per-server sync translation
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function fullSync(result: unknown): unknown {
  if (!isRecord(result) || !isRecord(result.capabilities)) return result;
  const prior = result.capabilities.textDocumentSync;
  const save = isRecord(prior) && isRecord(prior.save) && prior.save.includeText === true ? { includeText: true } : true;
  return { ...result, capabilities: { ...result.capabilities, textDocumentSync: { openClose: true, change: FULL, save } } };
}

// Without textDocument.diagnostic a checker pushes; initializationOptions are the primary's, meaningless to a checker
export function secondaryInit(params: unknown): Record<string, unknown> {
  const { initializationOptions: _primary, ...rest } = isRecord(params) ? params : {};
  const capabilities = isRecord(rest.capabilities) ? rest.capabilities : {};
  const { diagnostic: _pull, ...textDocument } = isRecord(capabilities.textDocument) ? capabilities.textDocument : {};
  return { ...rest, capabilities: { ...capabilities, textDocument } };
}

// The worker tells a type error from a lint rule by its source
export function mergeDiagnostics(lists: readonly (readonly unknown[] | undefined)[], names: readonly string[]): unknown[] {
  return lists.flatMap((list, index) => (list ?? []).map((d) =>
    (index === PRIMARY || !isRecord(d) || (typeof d.source === 'string' && d.source !== '') ? d : { ...d, source: names[index - 1] })));
}
```

- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/lsp-mux.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: add the LSP mux's sync, initialize and diagnostics helpers"`

---

## Task 5: `createMux` routing: requests, initialize fan-out, notifications, the init queue, shutdown and exit, the primary gone

**Files:** `src/lsp-mux.ts`, `test/lsp-mux.test.ts`

- [ ] **Write the failing tests** (append; a harness shared with Task 6):

```ts
import { createMux, MUX_INIT_ID, MUX_SHUTDOWN_ID, type MuxSecondary } from '../src/lsp-mux.js';

type Sent = Record<string, unknown>;
function harness(secondaries: MuxSecondary[] = [{ id: 'eslint', configuration: { validate: 'on' } }, { id: 'biome' }]) {
  const sent: [number, Sent][] = [];
  const client: Sent[] = [];
  const logs: string[] = [];
  let ends = 0;
  const mux = createMux({ root: '/w', secondaries, send: (i, m) => { sent.push([i, m as Sent]); }, toClient: (m) => { client.push(m as Sent); },
    log: (line) => { logs.push(line); }, end: () => { ends += 1; } });
  return { mux, client, logs, ends: () => ends, to: (i: number) => sent.filter(([j]) => j === i).map(([, m]) => m) };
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
```

- [ ] **Run and see them fail:** `pnpm exec tsc` reports `createMux` and `MUX_INIT_ID` not exported.
- [ ] **Implement.** Use a class so every method stays under 50 lines (as `ServerProcess` in `lsp-process.ts`). State is replaced, never mutated in place.

```ts
type Id = string | number;
interface Message { id?: Id | null; method?: string; params?: unknown; result?: unknown; error?: unknown }
export interface MuxSecondary { id: string; configuration?: unknown }
export interface MuxDeps {
  root: string; // the worktree: what a secondary's workspace/workspaceFolders gets
  secondaries: readonly MuxSecondary[]; // process i + 1, in the manifest's order; 0 is the primary
  send(index: number, message: object): void;
  toClient(message: object): void;
  log(line: string): void;
  end(): void; // the primary is gone
}
export interface Mux { fromClient(message: unknown): void; fromProcess(index: number, message: unknown): void; gone(index: number): void }

export const MUX_INIT_ID = 'hive-mux-initialize';
export const MUX_SHUTDOWN_ID = 'hive-mux-shutdown';
const BROADCAST: ReadonlySet<string> = new Set(['textDocument/didOpen', 'textDocument/didChange', 'textDocument/didSave', 'textDocument/didClose',
  'workspace/didChangeWatchedFiles', 'workspace/didChangeConfiguration']);
interface Secondary { readonly isReady: boolean; readonly isGone: boolean; readonly queue: readonly object[] }
const hasId = (m: Message): m is Message & { id: Id } => m.id !== undefined && m.id !== null;

class Multiplexer implements Mux {
  private secondaries: readonly Secondary[];
  private initId?: Id;
  private isEnded = false;
  constructor(private readonly deps: MuxDeps) { this.secondaries = deps.secondaries.map(() => ({ isReady: false, isGone: false, queue: [] })); }

  fromClient(raw: unknown): void {
    if (!isRecord(raw)) return;
    const m = raw as Message;
    if (typeof m.method !== 'string') return this.deps.send(PRIMARY, m); // the client's answer to a primary's request
    if (hasId(m)) return this.request(m as Message & { id: Id; method: string });
    this.notify(m as Message & { method: string });
  }
  fromProcess(index: number, raw: unknown): void { /* Task 5: primary pass-through + init result; secondary init answer. Task 6 adds the rest */ }
  gone(index: number): void { if (index === PRIMARY) { if (!this.isEnded) { this.isEnded = true; this.deps.end(); } return; } /* Task 6 */ }

  private request(m: Message & { id: Id; method: string }): void {
    this.deps.send(PRIMARY, m);
    if (m.method === 'initialize') {
      this.initId = m.id;
      this.each((i) => this.deps.send(i, { id: MUX_INIT_ID, method: 'initialize', params: secondaryInit(m.params) }));
    } else if (m.method === 'shutdown') this.each((i) => this.deps.send(i, { id: MUX_SHUTDOWN_ID, method: 'shutdown' }));
  }
  private notify(m: Message & { method: string }): void {
    this.deps.send(PRIMARY, m);
    if (m.method === 'exit') this.each((i) => this.deps.send(i, m)); // never queued: a secondary still starting must end too
    else if (BROADCAST.has(m.method)) this.each((i) => this.toSecondary(i, m));
  }
  private toSecondary(index: number, message: object): void {
    const s = this.secondaries[index - 1];
    if (s.isReady) this.deps.send(index, message);
    else this.patch(index, { queue: [...s.queue, message] });
  }
  private ready(index: number): void {
    const { queue } = this.secondaries[index - 1];
    this.patch(index, { isReady: true, queue: [] });
    this.deps.send(index, { method: 'initialized', params: {} });
    for (const message of queue) this.deps.send(index, message);
  }
  private each(f: (index: number) => void): void { this.secondaries.forEach((s, i) => { if (!s.isGone) f(i + 1); }); }
  private patch(index: number, change: Partial<Secondary>): void { this.secondaries = this.secondaries.with(index - 1, { ...this.secondaries[index - 1], ...change }); }
}
export const createMux = (deps: MuxDeps): Mux => new Multiplexer(deps);
```

  `fromProcess` in this task:
  - Primary: a response with `id === this.initId` and no error goes to `toClient({ ...m, result: fullSync(m.result) })`. Anything else goes to `toClient(m)`.
  - Secondary: a response with `id === MUX_INIT_ID` and no error calls `ready(index)`. Every other secondary message is dropped for now.
- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/lsp-mux.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: route the LSP mux's client traffic to its primary and checkers"`

---

## Task 6: `createMux`, secondary side: answered requests, merged diagnostics, a secondary gone, a refused initialize

**Files:** `src/lsp-mux.ts`, `test/lsp-mux.test.ts`

- [ ] **Write the failing tests** (append):

```ts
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
  assert.deepEqual(h.logs, ['eslint refused initialize: dropped']);
  h.mux.fromClient(OPEN);
  assert.equal(h.to(1).at(-1)?.method, 'exit');
});
```

- [ ] **Run and see them fail:** `pnpm exec tsc && node --test dist/test/lsp-mux.test.js`. The new tests fail on missing publishes, answers and log lines.
- [ ] **Implement** in `Multiplexer`, importing `answerServerRequest` from `./lsp-answers.js`. Private state:

```ts
private lists: ReadonlyMap<string, readonly (readonly unknown[] | undefined)[]> = new Map(); // uri → each process's latest list, 0 the primary's
private versions: ReadonlyMap<string, number> = new Map(); // uri → the primary's last version
```

  Methods (each under 50 lines):
  - `fromSecondary(index, m)`:
    - Response to `MUX_INIT_ID`: an error goes to `refused(index)`, otherwise `ready(index)`.
    - Any other response (for example `MUX_SHUTDOWN_ID`) is ignored.
    - A request is answered with `deps.send(index, answerServerRequest(m.id, m.method, m.params, deps.root, deps.secondaries[index - 1].configuration ?? null))`.
    - `publishDiagnostics` goes to `record(index, m.params)`. Any other notification is dropped.
  - `fromPrimary(m)`: the Task 5 behaviour, plus `publishDiagnostics` goes to `record(PRIMARY, m.params)` instead of passing through.
  - `record(index, params)`: refuse anything that is not `{ uri: string, diagnostics: unknown[] }`. For the primary, keep a numeric `version`. Replace the uri's row with `.with(index, diagnostics)` on a row of `secondaries.length + 1` entries (`Array.from({ length }, () => undefined)` when new). Then call `publish(uri)`.
  - `publish(uri)`: `toClient({ method: 'textDocument/publishDiagnostics', params: { uri, ...(version === undefined ? {} : { version }), diagnostics: mergeDiagnostics(row, names) } })`.
  - `gone(index)` for a secondary: if it is already gone, return. Otherwise `log(\`${id} stopped: its diagnostics are cleared\`)` and `drop(index)`.
  - `drop(index)`: `patch(index, { isGone: true, queue: [] })`. Then, for each uri whose row has `row[index] !== undefined`, set `undefined` and `publish(uri)`.
  - `refused(index)`: `log(\`${id} refused initialize: dropped\`)`, `deps.send(index, { method: 'exit' })`, then `drop(index)`. Its later close reaches `gone`, which returns early.
- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/lsp-mux.test.js`. The file stays under 400 lines; if the class nears it, move `fullSync`, `secondaryInit` and `mergeDiagnostics` to `src/lsp-mux-parts.ts`.
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: merge the checkers' diagnostics in the LSP mux"`

---

## Task 7: The mux process, `src/lsp-mux-main.ts`, end to end with fake Node servers

**Files:** create `src/lsp-mux-main.ts`, `test/lsp-mux-main.test.ts`. Modify `src/lsp-mux-manifest.ts` (`LSP_MUX_JS`).

- [ ] **Write the failing test** `test/lsp-mux-main.test.ts`:

```ts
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

interface Client { request(id: number, method: string, params: unknown): Promise<Record<string, unknown>>; notify(method: string, params?: unknown): void;
  diagnostics(uri: string): Record<string, unknown>[] | undefined; stderr(): string; exited: Promise<number | null>; child: ChildProcess }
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
```

- [ ] **Run and see it fail:** `pnpm exec tsc` reports `LSP_MUX_JS` not exported. After adding the constant only, `node --test dist/test/lsp-mux-main.test.js` fails because `lsp-mux-main.js` does not exist.
- [ ] **Implement.**
  - `src/lsp-mux-manifest.ts`:

```ts
import { fileURLToPath } from 'node:url';
/** The mux's script in the compiled output, beside run.js (dist/src/): resolved as the daemon's RUN_JS is. */
export const LSP_MUX_JS: string = fileURLToPath(new URL('./lsp-mux-main.js', import.meta.url));
```

  - `src/lsp-mux-main.ts`. Header comment: the process Claude Code starts for a `.lsp.json` entry with checkers; argv is the manifest; children run with argv and never a shell; the cwd is the worker's worktree.

```ts
import { type ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { resolveExec } from './exec-path.js';
import { findCandidate } from './formatter-detect.js';
import { HOST } from './host-fs.js';
import { killTree, treeSpawnOptions } from './kill-tree.js';
import { configurationOf } from './lsp-answers.js';
import { createDecoder, frame } from './lsp-framing.js';
import { createMux, type Mux } from './lsp-mux.js';
import { type MuxChecker, type MuxLaunch, type MuxManifest, parseManifest } from './lsp-mux-manifest.js';

const BAD_MANIFEST = 2;
const NO_PRIMARY = 1; // the primary could not start, or ended without a code
interface Planned { name: string; launch: MuxLaunch; configuration?: unknown } // name '' is the primary: its stderr is the entry's own, unprefixed
const say = (line: string): void => { process.stderr.write(`hive lsp mux: ${line}\n`); };

async function readManifest(path: string | undefined): Promise<MuxManifest | { failure: string }> // 'no manifest given' / 'the manifest cannot be read' / parseManifest

// The worktree's own copy wins, as in the editor (lsp-host.ts launchOf); else the Hive's install
async function checkerLaunch(checker: MuxChecker, root: string): Promise<MuxLaunch | undefined> {
  const own = checker.project === undefined ? undefined : await findCandidate(HOST, checker.project.candidates, root, '');
  return own !== undefined && checker.project !== undefined ? { command: own, args: checker.project.args } : checker.hive;
}

// A linter that is absent must never cost the worker its language server: one line, and the mux runs without it
async function secondariesOf(checkers: readonly MuxChecker[], root: string): Promise<Planned[]> {
  const found = await Promise.all(checkers.map(async (checker) => ({ checker, launch: await checkerLaunch(checker, root) })));
  return found.flatMap(({ checker, launch }) => {
    if (launch !== undefined) return [{ name: checker.id, launch, configuration: configurationOf(checker.id, root) }];
    say(`${checker.id} skipped: no copy in the project and no install of the Hive's`);
    return [];
  });
}

// One child, its stdout decoded, its stderr forwarded line by line; onClose runs once, after an error or a close
function startChild(planned: Planned, env: NodeJS.ProcessEnv, onMessage: (m: unknown) => void, onClose: (code: number | null) => void): ChildProcess | undefined {
  let run: ReturnType<typeof resolveExec>;
  try { run = resolveExec(planned.launch.command, planned.launch.args, { platform: process.platform, env }); } catch { return undefined; }
  const child = spawn(run.file, [...run.args], { cwd: process.cwd(), env: { ...env, ...run.env }, stdio: 'pipe',
    windowsVerbatimArguments: run.windowsVerbatimArguments, ...treeSpawnOptions(process.platform) });
  let isClosed = false;
  const close = (code: number | null): void => { if (!isClosed) { isClosed = true; onClose(code); } };
  const label = planned.name === '' ? 'the language server' : planned.name;
  child.stdout.on('data', createDecoder(onMessage, (reason) => say(`${label}: ${reason}`), (reason) => { say(`${label}: ${reason}`); void killTree(child.pid, process.platform); }));
  createInterface({ input: child.stderr }).on('line', (line) => { process.stderr.write(planned.name === '' ? `${line}\n` : `${planned.name}: ${line}\n`); });
  child.stdin.on('error', () => undefined); // EPIPE once it died: its close tells
  child.on('error', () => close(null));
  child.on('close', (code) => close(code));
  return child;
}

async function main(): Promise<void> {
  const manifest = await readManifest(process.argv[2]);
  if ('failure' in manifest) { say(manifest.failure); process.exitCode = BAD_MANIFEST; return; }
  const root = process.cwd();
  const { ELECTRON_RUN_AS_NODE: _electron, ...env } = process.env; // how the Hive runs this script, not something a server should inherit
  const secondaries = await secondariesOf(manifest.checkers, root);
  let children: readonly (ChildProcess | undefined)[] = [];
  let primaryCode: number | null = null;
  // stdout flushed first: an exit right after a write would lose the last frame on a pipe that is asynchronous
  const stop = (code: number): void => {
    void Promise.all(children.map((c) => killTree(c?.pid, process.platform))).finally(() => process.stdout.write('', () => process.exit(code)));
  };
  const mux: Mux = createMux({
    root, secondaries: secondaries.map(({ name, configuration }) => ({ id: name, configuration })),
    send: (i, m) => { const stdin = children[i]?.stdin; if (stdin?.writable) stdin.write(frame({ jsonrpc: '2.0', ...m })); },
    toClient: (m) => { process.stdout.write(frame({ jsonrpc: '2.0', ...m })); },
    log: say, end: () => stop(primaryCode ?? NO_PRIMARY),
  });
  children = [{ name: '', launch: manifest.primary }, ...secondaries].map((planned, i) =>
    startChild(planned, env, (m) => mux.fromProcess(i, m), (code) => { if (i === 0) primaryCode = code; mux.gone(i); }));
  children.forEach((c, i) => { if (c === undefined) mux.gone(i); });
  process.stdin.on('data', createDecoder((m) => mux.fromClient(m), say));
  process.stdin.on('end', () => stop(0)); // Claude Code is gone: nothing may outlive it
}

await main();
```

  When the primary has not started, `stop(NO_PRIMARY)` runs through `gone(0)`. A secondary that fails to start is dropped through `gone(i)` with its log line. No `process.kill(-…)` and no literal `detached: true` appear, so `test/tree-spawns.test.ts` stays green.
- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/lsp-mux-main.test.js dist/test/tree-spawns.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: run the LSP mux over a language server and its checkers"`

---

## Task 8: `workerLaunches` and `renderWorkerLsp` attach the checkers; `writeOne` writes the manifests

**Files:** `src/worker-lsp.ts`, `test/worker-lsp.test.ts`

- [ ] **Write the failing tests.** Edit `test/worker-lsp.test.ts`:
  - Add the imports `LSP_MUX_JS` (from `../src/lsp-mux-manifest.js`) and `serverNames`.
  - Change the `renderWorkerLsp` calls to the new signature `(config, workspace, launches, dir)`. Read `.servers` where the old return was used.
  - Checkers are on by default, and biome, oxlint and ruff have project candidates. So the two existing render tests now pass `editor({ ...NO_CHECKERS, … })` to keep asserting the plain file.
  - The `workerLaunches` test now expects `['biome/biome', 'gopls/gopls', 'pyright/pyright-langserver']` with PATH and `['gopls/gopls']` without. Rename it: "…a checker's server is in, keyed as a language's".

```ts
const OFF = { enabled: false, args: [], workspaces: 'all' } as const;
const on = (args: string[] = [], workspaces: 'all' | string[] = 'all') => ({ enabled: true, args, workspaces });
// Every checker with a server off: the plain file of #803
const NO_CHECKERS: EditorConfig['languages'] = {
  typescript: { checkers: { biome: OFF, eslint: OFF, oxlint: OFF } }, web: { checkers: { biome: OFF } }, python: { checkers: { ruff: OFF } }, terraform: { checkers: { tflint: OFF } },
};
const only = (languages: EditorConfig['languages']): EditorConfig['languages'] =>
  Object.fromEntries(Object.entries(NO_CHECKERS).map(([id, c]) => [id, { checkers: { ...c?.checkers, ...languages[id as keyof typeof languages]?.checkers } }]));
const DIR = join('/h', 'lsp', WORKSPACE);
const TS_EXTENSIONS = { '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact', '.mjs': 'javascript', '.cjs': 'javascript' };

test('no checker on: every entry as #803 writes it, no manifest (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(NO_CHECKERS), WORKSPACE, ALL, DIR);
  assert.deepEqual(files?.manifests, {});
  assert.deepEqual(files?.servers['typescript-language-server'], { command: '/n/node', args: ['--stdio'], extensionToLanguage: TS_EXTENSIONS });
});

test('eslint on for typescript: its entry runs the mux under ELECTRON_RUN_AS_NODE on its manifest, which holds the language server and eslint\'s Hive launch, no project copy (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(only({ typescript: { checkers: { eslint: on() } } })), WORKSPACE, ALL, DIR);
  assert.deepEqual(files?.servers['typescript-language-server'], {
    command: process.execPath, args: [LSP_MUX_JS, join(DIR, 'mux-typescript-language-server.json')], env: { ELECTRON_RUN_AS_NODE: '1' }, extensionToLanguage: TS_EXTENSIONS,
  });
  assert.deepEqual(files?.manifests, { 'mux-typescript-language-server.json': {
    primary: { command: '/n/node', args: ['--stdio'] }, checkers: [{ id: 'eslint', hive: { command: '/n/eslint', args: ['--stdio'] } }],
  } });
  assert.equal(files?.servers['vscode-css-language-server'].command, '/n/css', 'web has no checker on: plain');
});

test('biome joins the typescript entry and each of web\'s three, with its Hive launch and the project\'s copy; extra args go after the server\'s own (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(only({ web: { checkers: { biome: on(['--config-path', 'x']) } } })), WORKSPACE, ALL, DIR);
  assert.deepEqual(Object.keys(files?.manifests ?? {}).sort(), ['mux-typescript-language-server.json', 'mux-vscode-css-language-server.json',
    'mux-vscode-html-language-server.json', 'mux-vscode-json-language-server.json']);
  assert.deepEqual(files?.manifests['mux-vscode-css-language-server.json']?.checkers, [{ id: 'biome',
    hive: { command: '/n/biome', args: ['--stdio', '--config-path', 'x'] }, project: { candidates: ['node_modules/.bin/biome'], args: ['lsp-proxy', '--config-path', 'x'] } }]);
});

test('a checker off, out of the workspace\'s scope, or neither installed nor with a project copy is absent (F5F62API-1)', () => {
  const siteOnly = editor(only({ typescript: { checkers: { eslint: on([], ['site']) } } }));
  assert.deepEqual(renderWorkerLsp(siteOnly, WORKSPACE, ALL, DIR)?.manifests, {});
  assert.ok(renderWorkerLsp(siteOnly, 'site', ALL, DIR)?.manifests['mux-typescript-language-server.json']);
  const noEslint = new Map([...ALL].filter(([key]) => !key.startsWith('eslint/')));
  assert.deepEqual(renderWorkerLsp(editor(only({ typescript: { checkers: { eslint: on() } } })), WORKSPACE, noEslint, DIR)?.manifests, {});
});

test('serverNames lists each entry, then each checker it carries as <binary>+<checker> (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(only({ typescript: { checkers: { eslint: on(), oxlint: on() } } })), WORKSPACE, ALL, DIR);
  assert.deepEqual(files === undefined ? [] : serverNames(files).filter((n) => n.startsWith('typescript')),
    ['typescript-language-server', 'typescript-language-server+eslint', 'typescript-language-server+oxlint']);
});

test('write puts each mux manifest in the workspace\'s plugin folder, where its .lsp.json entry points (F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, launches: async () => ALL });
  await lsp.write(configOf(only({ typescript: { checkers: { eslint: on() } } }), [TWO[0]]));
  const dir = workerLspPath(home, WORKSPACE);
  const entry = (JSON.parse(await readFile(join(dir, '.lsp.json'), 'utf8')) as Record<string, { args: string[] }>)['typescript-language-server'];
  assert.equal(entry.args[1], join(dir, 'mux-typescript-language-server.json'));
  assert.equal((JSON.parse(await readFile(entry.args[1], 'utf8')) as { checkers: { id: string }[] }).checkers[0].id, 'eslint');
});
```

- [ ] **Run and see them fail:** `pnpm exec tsc` reports that `renderWorkerLsp` takes 3 arguments and that `serverNames` is not exported.
- [ ] **Implement** in `src/worker-lsp.ts`. Replace the comment at line 58 with one saying why the mux exists. Imports: `CHECKERS`, `checkerArgs`, `checkerOn`, `type LspCheckerDef` from `./checkers.js`; `LSP_MUX_JS`, `type MuxChecker`, `type MuxManifest`, `muxManifestName` from `./lsp-mux-manifest.js`; `type LanguageId` from `./types.js`.

```ts
// Each catalog language's own server. Claude Code takes the first server that claims an extension, so a checker's server (#782) cannot be an
// entry of its own: it would shadow the language's server or be shadowed by it. It joins the entry through the LSP mux (F5F62API-1) instead
const LANGUAGE_SERVERS = [...new Set(LANGUAGES.flatMap((l) => (l.server === undefined ? [] : [l.server])))];
// The checkers that join an entry: dart's server is the dart language's own, already an entry
const MUX_CHECKERS = CHECKERS.filter((def): def is LspCheckerDef => def.kind === 'lsp' && !LANGUAGE_SERVERS.includes(def.server));
// Electron's execPath runs a script as plain Node only with it (src/daemon.ts); the one place the fallback of Task 1 would change
const MUX_RUNTIME = { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } as const;

/** A workspace's plugin files (#803, F5F62API-1): its servers, and the manifest of each entry that runs the mux, keyed by file name. */
export interface WorkerLspFiles { servers: LspFile; manifests: Record<string, MuxManifest> }
```

  - `workerLaunches`: `const ids = [...LANGUAGE_SERVERS, ...MUX_CHECKERS.map((def) => def.server)];` and iterate over `ids` instead of `LANGUAGE_SERVERS`. Update its doc comment to "every language server and checker server binary…".
  - `plainEntries(config, workspace, launches): ReadonlyMap<string, { entry: LspServerEntry; languages: ReadonlySet<LanguageId> }>`: today's body of `renderWorkerLsp`, with each pair also carrying `language: l.id`. It keeps the existing local-accumulator comment.
  - `muxChecker(editor, def, launches): MuxChecker | undefined`:
    - `extra = checkerArgs(editor, def)`.
    - `hive = launches.get(\`${def.server}/${serverDef(def.server).binaries[0]}\`)`, with `extra` appended.
    - `project = def.launchesProject && def.project.length > 0 ? { candidates: [...def.project], args: [...serverDef(def.server).args, ...extra] } : undefined`.
    - Return undefined when both are absent (decision 8).
  - `entryCheckers(editor, workspace, languages, launches): MuxChecker[]`: `MUX_CHECKERS.filter((def) => def.languages.some((l) => languages.has(l) && checkerOn(editor, l, def.id, workspace))).flatMap((def) => muxChecker(editor, def, launches) ?? [])`.
  - `renderWorkerLsp`:

```ts
export function renderWorkerLsp(config: Pick<Config, 'editor'>, workspace: string, launches: ReadonlyMap<string, Launch>, dir: string): WorkerLspFiles | undefined {
  const plain = plainEntries(config, workspace, launches);
  if (plain.size === 0) return undefined;
  const rendered = [...plain].map(([binary, { entry, languages }]) => {
    const checkers = entryCheckers(config.editor, workspace, languages, launches);
    if (checkers.length === 0) return { binary, entry };
    const name = muxManifestName(binary);
    const mux: LspServerEntry = { command: MUX_RUNTIME.command, args: [LSP_MUX_JS, join(dir, name)], env: { ...MUX_RUNTIME.env }, extensionToLanguage: entry.extensionToLanguage };
    return { binary, entry: mux, manifest: { name, content: { primary: { command: entry.command, args: entry.args }, checkers } } };
  });
  return {
    servers: Object.fromEntries(rendered.map((r) => [r.binary, r.entry])),
    manifests: Object.fromEntries(rendered.flatMap((r) => (r.manifest === undefined ? [] : [[r.manifest.name, r.manifest.content]]))),
  };
}

/** run.spawned's names (#803, F5F62API-1): each entry, then each checker its mux runs as <binary>+<checker>. */
export const serverNames = ({ servers, manifests }: WorkerLspFiles): string[] =>
  Object.keys(servers).flatMap((binary) => [binary, ...(manifests[muxManifestName(binary)]?.checkers ?? []).map((c) => `${binary}+${c.id}`)]);
```

  - `writeOne`: call `renderWorkerLsp(config, workspace.name, await launchesOn(path), dir)`. Then:

```ts
// The manifests before .lsp.json: a run starting mid-write never reads an entry whose manifest is not on disk
for (const [name, manifest] of Object.entries(files.manifests)) await put(join(dir, name), `${JSON.stringify(manifest, null, 2)}\n`);
for (const id of AGENT_IDS) for (const file of runners[id].lspPlugin(files.servers)) await put(join(dir, file.path), file.content);
written.set(workspace.name, Object.keys(files.servers)); // names with checkers come in Task 9
```

  `worker-lsp.ts` should end near 280 lines. If it passes 400, move `MUX_CHECKERS`, `muxChecker`, `entryCheckers` and `serverNames` to `src/worker-lsp-checkers.ts`, as the spec allows.
- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/worker-lsp.test.js dist/test/server-worker-lsp.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: attach the checkers' servers to the workers' language-server entries"`

---

## Task 9: Stale manifests go; `run.spawned` lists `<binary>+<checker>`

**Files:** `src/worker-lsp.ts`, `test/worker-lsp.test.ts`

- [ ] **Write the failing tests:**

```ts
test('servers() lists each attached checker as <binary>+<checker>; a manifest whose entry lost its checkers is removed (F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, launches: async () => ALL });
  await lsp.write(configOf(only({ typescript: { checkers: { eslint: on() } } }), [TWO[0]]));
  const manifest = join(workerLspPath(home, WORKSPACE), 'mux-typescript-language-server.json');
  assert.deepEqual(lsp.servers(WORKSPACE).filter((n) => n.startsWith('typescript')), ['typescript-language-server', 'typescript-language-server+eslint']);
  await lsp.write(configOf(NO_CHECKERS, [TWO[0]]));
  assert.deepEqual([lsp.servers(WORKSPACE).filter((n) => n.startsWith('typescript')), await gone(manifest)], [['typescript-language-server'], true]);
});
```

  Update the existing `a workspace's own PATH…` test. ruff is on by default and has project candidates, so pyright's entry now carries it: expect `[['pyright-langserver', 'pyright-langserver+ruff'], []]`.
- [ ] **Run and see them fail:** `pnpm exec tsc && node --test dist/test/worker-lsp.test.js`. Expect `+eslint` missing and the manifest still present.
- [ ] **Implement:**

```ts
const MUX_FILE = /^mux-.+\.json$/;
// An entry that lost its checkers runs its plain server again: its old manifest would only mislead whoever reads the folder
async function removeStaleManifests(dir: string, kept: Readonly<Record<string, unknown>>): Promise<void> {
  for (const name of await readdir(dir)) if (MUX_FILE.test(name) && !Object.hasOwn(kept, name)) await rm(join(dir, name), { force: true });
}
```

  In `writeOne`, after the runners' files, call `await removeStaleManifests(dir, files.manifests)` and `written.set(workspace.name, serverNames(files))`. Update the `servers` doc in `WorkerLsp` to: "its .lsp.json's entry names and each attached checker as `<binary>+<checker>`".
- [ ] **Run green:** `pnpm exec tsc && node --test dist/test/worker-lsp.test.js dist/test/server-worker-lsp.test.js`
- [ ] **Commit:** `pnpm test:affected`, then `git commit -m "feat: list the workers' checkers in run.spawned and drop stale mux manifests"`

---

## Task 10: Whole-suite and manual verification

- [ ] `pnpm test` (the whole suite, as CI runs it) and `pnpm lint`.
- [ ] Manual check:
  1. Run `pnpm start` with a workspace that has a TypeScript project with eslint in it, eslint on in Settings, and the eslint server installed.
  2. Check that `<home>/lsp/<workspace>/.lsp.json` has the mux entry and `mux-typescript-language-server.json` sits beside it.
  3. Start a worker and have it introduce an unused variable.
  4. The session should show eslint's finding (source `eslint`) beside the TypeScript diagnostics, and hover should still answer.
  5. `run.spawned` in the run log should list `typescript-language-server+eslint`.
  6. Turn eslint off in Settings: the manifest disappears and the entry is plain again.
- [ ] Record the Task 1 probe result and this check in the PR body. No commit.

---

## Testing Strategy

- **Unit:** `test/lsp-mux.test.ts` (pure core: routing, Full sync, secondary init, queue, answers, merge, gone, refused init), `test/lsp-mux-manifest.test.ts`, `test/lsp-answers.test.ts`, `test/checkers.test.ts` (`checkerArgs`), `test/worker-lsp.test.ts` (render, names, writes) and `test/agents/claude-home.test.ts` (`env`).
- **Integration / end to end:** `test/lsp-mux-main.test.ts` runs the compiled mux against fake Node servers. It covers merge, project-copy precedence, a skipped checker, the primary's exit code, client EOF, a bad manifest and packaging. It runs on the Windows lane through a `.cmd` project copy.
- **Regression:** the existing `test/lsp-process.test.ts` and `test/lsp-host.test.ts` (the eslint settings test) stay green unchanged after Task 2.
- **Manual:** the Task 1 probe against the installed Claude Code, and the Task 10 worker session.

## Risks & Mitigations

- **Risk:** Claude Code ignores `env`, or refuses an absolute command with a space (`/Applications/Agent Hive.app/...`).
  - Mitigation: the Task 1 probe checks both. The fallback is a one-constant change (`MUX_RUNTIME` becomes the absolute `node` from `findOnPath`, no `env`). An entry whose PATH has no node then stays plain.
- **Risk:** checkers are on by default, and biome, oxlint and ruff have project candidates. So most TypeScript, web and Python workspaces get the mux even when the project has none of these linters, at the cost of one Node process per entry per worker.
  - Mitigation: this is accepted per spec decision 8. When nothing is found the mux runs the primary alone, with one stderr line per skipped checker. A later change could check the workspace's main checkout at write time.
- **Risk:** a checker crashes or never answers initialize.
  - Mitigation: a crash drops it and clears its diagnostics. Until it answers initialize, document notifications for it are only queued, and the primary is never held.
- **Risk:** orphaned servers when Claude Code dies.
  - Mitigation: stdin EOF triggers `killTree` on every child, and the children are spawned with `treeSpawnOptions`.
- **Risk:** extra args (which may hold a token) leak.
  - Mitigation: they live only in the manifest, in the 0700 plugin folder. The mux never prints a command line, and an e2e assertion checks stderr holds no command.

## Decisions taken while planning

1. **`eslintSettings` goes to a new `src/lsp-answers.ts`, not `src/checkers.ts`.** `checkers.ts` is imported by the page (`src/ui/lib/settings-format.ts`) and promises no node import, while `eslintSettings` uses `node:path`. The same module takes `lsp-process.ts`'s `hostAnswer` (now `answerServerRequest`), so the editor's host and the mux give literally the same answers (spec decision 11: "Same answers lsp-process.ts gives").
2. **A secondary's unknown request gets lsp-process's "method not found" error.** Spec decision 11 says `null`, but it also says to give the answers `lsp-process.ts` gives. Reusing those answers wins: either way the secondary never blocks. `workspace/workspaceFolders` gets the worktree, as in the editor.
3. **The manifest carries no `configuration`.** eslint's settings name the root, which is the worker's worktree and only known when the mux starts. The mux computes `configurationOf(id, cwd)`. The spec's test "manifest has eslint with settings" becomes "the mux answers eslint's `workspace/configuration` with its settings": unit tests in Tasks 2 and 6, end to end through the real process.
4. **Manifest shape** is `{ primary: {command, args}, checkers: [{ id, hive?: {command, args}, project?: {candidates, args} }] }`.
   - `hive.args` is the install's args plus the extra args.
   - `project.args` is the server's catalog args plus the extra args, as `lsp-host.ts` launches a project copy.
   - At least one of `hive`/`project` must be present.
   - Validation uses `zod` (already a dependency), strict, with an error line that names a field path and never a value.
5. **Extra args follow the editor's rule** (the first of the checker's languages that sets some), shared as `checkerArgs` in `checkers.ts`.
6. **Which checkers can join** is decided by a rule, "an lsp checker whose server is not a language's own", rather than naming dart. Same result as spec decision 2.
7. **A third module, `src/lsp-mux-manifest.ts`**, holds the types, `parseManifest`, `muxManifestName` and `LSP_MUX_JS`. `worker-lsp.ts` must not import the entry script, which runs on import. Its `new URL('./lsp-mux-main.js', import.meta.url)` is also the edge `scripts/test-affected.mjs` follows.
8. **The pure core is a class** (`Multiplexer`, behind `createMux`), as `ServerProcess` is, so every function stays under 50 lines. State fields are replaced, never mutated in place.
9. **Secondaries get the client's initialize minus `initializationOptions`** (the primary's) and minus `textDocument.diagnostic`.
10. **The Full-sync override keeps the primary's `save.includeText: true`** when it asked for it; otherwise `save: true`.
11. **`shutdown` and `exit` go straight to every live secondary, never queued.** A secondary whose initialize fails is sent `exit`, dropped and logged.
12. **The primary's stderr is forwarded unprefixed** (it is the entry's own server, as without the mux). Each checker's lines are prefixed `<id>: `, and the mux's own lines `hive lsp mux: `.
13. **Exit codes:** 2 for an unreadable manifest, 1 when the primary cannot start or ends without a code, otherwise the primary's code. Stdin EOF (Claude Code gone) kills every child and exits 0. Children are spawned with `treeSpawnOptions` and ended with `killTree`, the repo's one shared kill (#637). `ELECTRON_RUN_AS_NODE` is removed from the children's env.
14. **Manifests are written before `.lsp.json`**, using the existing temp+rename `put`. Stale `mux-*.json` files are removed after it.
15. **`servers()` order:** each entry, immediately followed by its `<binary>+<checker>` names in manifest order.
16. **Packaging needs no build change.** `tsc` compiles `src/lsp-mux-main.ts` to `dist/src/lsp-mux-main.js` beside `run.js`, and `electron-builder.yml` ships `dist/**` with `asar: false`. The check is an assertion in `test/lsp-mux-main.test.ts`, not its own task.
17. **No timeout** on a primary or secondary that never answers initialize, matching #803 and `lsp-process.ts`. Claude Code's own startup timeout governs the entry.
18. **Test names carry `(F5F62API-1)`**, as existing tests carry their issue number.
