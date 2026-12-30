# Readable, Logged Error Toasts Implementation Plan

> **For agentic workers:** implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking; every task ends with `pnpm test:affected` green and a commit.

**Goal:** Error toasts stay 15 seconds with a close and a copy button, and every one shown leaves a masked line in hive.log with its text and where it came from.

**Architecture:** Every UI module already raises its toasts through `src/ui/lib/toast.ts`, so the wrapper gains the new options and hands each error to a small reporter. The reporter posts to a new route, `POST /ui-errors`, which masks the text and writes one hive.log line; what cannot be delivered waits in `localStorage`. A vite plugin stamps the raising module's path into each import at build time.

**Tech Stack:** Node 24, TypeScript strict (ESM), Express, React 19, sonner 2.0.8, lucide-react, vite 8, `node:test` and vitest.

**Spec:** `design/specs/2026-12-30-error-toasts-readable-logged-design.md`

## Global Constraints

- Test command: `pnpm test:affected`. It must be green before every commit. A RED step may run one file: `pnpm exec tsc && node --test dist/test/<file>.test.js` for `node:test`, `pnpm exec vitest run test/ui/<file>.test.tsx` for vitest. A `tsc` or import error for a symbol that does not exist yet counts as the failing run.
- Node 24, pnpm, TypeScript strict, no `any`. ESM: every relative import ends in `.js`. The `@/` alias is not used in a `src/ui/lib/*.ts` file the root `tsc` compiles.
- No new runtime dependency.
- Tokens never reach a log line or a test fixture: a test builds its token at run time.
- No absolute home path of a real machine, no account name and no GitHub Project number in `src/`, `test/` or `assets/`.
- New files under 400 lines, functions under 50. Code comments in English, saying why and not what.
- UI copy ships in English and Portuguese in `src/ui/i18n.ts`.
- `src/orchestrator.ts`, `src/types.ts`, `src/facts.ts` and `http.error` do not change.
- Conventional commits (`<type>: <description>`), no `Co-Authored-By`, no `Claude-Session` trailer.
- Nothing is created, edited or committed under `docs/`, and `gh` is never called.
- Exact values: 15 000 ms, 200 queued entries, 1000 characters per text, 20 failures kept for 10 000 ms, a 2000 ms copy mark.

## File map

| File | Change |
|---|---|
| `src/ui-errors.ts` | new — the route's path and the `UiError` shape, shared by page and server (Task 1) |
| `src/server-ui-errors.ts` | new — `POST /ui-errors`: validation, masking, the line (Task 1) |
| `src/server.ts` | modified — registers the route beside `registerReportRoutes` (Task 1) |
| `src/server-facts.ts` | modified — `NOT_ACTIONS` gains the route (Task 1) |
| `src/benchmark/run-mode.ts` | modified — the route is no viewer write (Task 1) |
| `test/server-ui-errors.test.ts` | new — the route (Task 1) |
| `test/server-facts.test.ts`, `test/benchmark/run-mode.test.ts` | modified — the route's exemptions (Task 1) |
| `src/ui/lib/failed-requests.ts` | new — the last failed requests, matched by message (Task 2) |
| `src/ui/lib/api.ts` | modified — `parseJson` notes a failure; the route skips the write gate (Task 2) |
| `src/ui/lib/ui-error-log.ts` | new — the reporter and its queue (Task 2) |
| `test/ui/setup.ts` | modified — no other test file sends real reports (Task 2) |
| `test/ui/failed-requests.test.tsx`, `test/ui/ui-error-log.test.tsx` | new (Task 2) |
| `test/ui/api-write-gate.test.tsx` | modified — the gate's exemption (Task 2) |
| `src/ui/lib/copy-error-button.ts` | new — the copy button (Task 3) |
| `src/ui/lib/toast.ts` | modified — `toastFrom`, the 15 s, the buttons, the report (Task 3) |
| `src/ui/i18n.ts` | modified — `toast.copyFailed` (Task 3) |
| `src/ui/components/ReportDialog.tsx` | modified — its clipboard refusal has no copy button (Task 3) |
| `test/ui/copy-error-button.test.tsx` | new (Task 3) |
| `test/ui/toast.test.tsx`, `test/ui/ReportDialog.test.tsx` | modified (Task 3) |
| `src/ui/app-setup.tsx` | modified — the lost-connection toast leaves on reconnection; the queue is flushed (Task 4) |
| `test/ui/app-setup.test.tsx` | modified (Task 4) |
| `scripts/toast-origin.mjs`, `scripts/toast-origin.d.mts` | new — the vite plugin (Task 5) |
| `vite.config.ts` | modified — adds it (Task 5) |
| `test/toast-origin.test.ts` | new (Task 5) |

## Index

| Task | Files | Lines | Risk |
|---|---|---|---|
| [Task 1: The route that logs a UI error](#task-1-the-route-that-logs-a-ui-error) | `src/ui-errors.ts`, `src/server-ui-errors.ts`, `src/server.ts`, `src/server-facts.ts`, `src/benchmark/run-mode.ts`, `test/server-ui-errors.test.ts`, `test/server-facts.test.ts`, `test/benchmark/run-mode.test.ts` | ~75 | Low |
| [Task 2: The page reporter and its queue](#task-2-the-page-reporter-and-its-queue) | `src/ui/lib/failed-requests.ts`, `src/ui/lib/api.ts`, `src/ui/lib/ui-error-log.ts`, `test/ui/setup.ts`, `test/ui/failed-requests.test.tsx`, `test/ui/ui-error-log.test.tsx`, `test/ui/api-write-gate.test.tsx` | ~125 | Medium |
| [Task 3: Error toasts that stay, copy and report](#task-3-error-toasts-that-stay-copy-and-report) | `src/ui/lib/copy-error-button.ts`, `src/ui/lib/toast.ts`, `src/ui/i18n.ts`, `src/ui/components/ReportDialog.tsx`, `test/ui/copy-error-button.test.tsx`, `test/ui/toast.test.tsx`, `test/ui/ReportDialog.test.tsx` | ~85 | Medium |
| [Task 4: The lost connection](#task-4-the-lost-connection) | `src/ui/app-setup.tsx`, `test/ui/app-setup.test.tsx` | ~10 | Low |
| [Task 5: The origin stamped at build](#task-5-the-origin-stamped-at-build) | `scripts/toast-origin.mjs`, `scripts/toast-origin.d.mts`, `vite.config.ts`, `test/toast-origin.test.ts` | ~45 | Medium |

## Tasks

### Task 1: The route that logs a UI error

<details>
<summary>Task 1: The route that logs a UI error</summary>

**Files:**
- Create: `src/ui-errors.ts`, `src/server-ui-errors.ts`
- Modify: `src/server.ts:162` (imports) and `src/server.ts:1744-1751` (registration), `src/server-facts.ts:41-42`, `src/benchmark/run-mode.ts:115-120`
- Test: `test/server-ui-errors.test.ts` (new), `test/server-facts.test.ts:242-258`, `test/benchmark/run-mode.test.ts:92` and after line 220

**Interfaces:**
- Consumes: `maskPaths(message, platform, home)` from `src/home-log.ts`, `maskTokens(text)` from `src/report-mask.ts`, `isJsonObject(value)` from `src/state-guards.ts`, `Logger` from `src/log.ts`.
- Produces: `UI_ERRORS_PATH = '/ui-errors'`, `interface FailedRequest { path: string; status: number }`, `interface UiError { title: string; description: string; window: 'main' | 'detached'; origin: string; at: string; request?: FailedRequest }`, `firstLine(text: string): string` and `requestLabel(path: string): string`, all from `src/ui-errors.ts`.

- [ ] **Step 1: Write the failing tests**

Create `test/server-ui-errors.test.ts`:

```ts
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLogger, LOG_FILE, type Logger } from '../src/log.js';
import { createServer } from '../src/server.js';
import { registerUiErrorRoutes, uiErrorLine } from '../src/server-ui-errors.js';
import type { UiError } from '../src/ui-errors.js';
import { fakeLog } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const AT = '2026-12-30T14:32:08.101Z';
const HOME = '/home/ana';
const token = (): string => `ghp_${randomBytes(18).toString('hex')}`; // built at runtime: no token in a fixture
const uiError = (over: Partial<UiError> = {}): UiError => ({
  title: 'the task is already running', description: '', window: 'main', origin: 'components/run-refusal-toast', at: AT,
  request: { path: '/tasks/local%3A2', status: 409 }, ...over,
});

async function routes(t: TestContext, log: Pick<Logger, 'record'>): Promise<(body: unknown) => Promise<[number, unknown]>> {
  const app = express();
  app.use(express.json());
  registerUiErrorRoutes(app, { log, platform: 'linux', userHome: HOME });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ui-errors`;
  return async (body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
}

test('POST /ui-errors writes one error line, the origin and the request before the text', async (t) => {
  const { log, lines } = fakeLog();
  const post = await routes(t, log);
  assert.deepEqual(await post(uiError()), [200, { ok: true }]);
  assert.deepEqual(lines, [
    `ERROR ui.error window=main from=components/run-refusal-toast request=/tasks/local%3A2 status=409 shown=${AT}: the task is already running`,
  ]);
});

test('without a request the line has neither request= nor status=; a description follows the title; no text at all says so', () => {
  const line = (over: Partial<UiError>): string => uiErrorLine(uiError({ request: undefined, window: 'detached', origin: 'app-setup', ...over }), 'linux', HOME);
  assert.equal(line({ title: 'lost' }), `ui.error window=detached from=app-setup shown=${AT}: lost`);
  assert.equal(line({ title: 'lost', description: 'why' }), `ui.error window=detached from=app-setup shown=${AT}: lost: why`);
  assert.equal(line({ title: '', description: 'why' }), `ui.error window=detached from=app-setup shown=${AT}: why`);
  assert.equal(line({ title: '' }), `ui.error window=detached from=app-setup shown=${AT}: (no text)`);
});

test('a token, a link and a home path in the text are masked on linux and on win32', () => {
  const linux = uiErrorLine(uiError({ title: `open '${HOME}/code/x.ts' with ${token()}, see https://example.com/a` }), 'linux', HOME);
  assert.ok(linux.endsWith(": open '<path>' with <token>, see <url>"), linux);
  const windowsHome = 'C:\\Users\\ana';
  const win32 = uiErrorLine(uiError({ title: `open '${windowsHome}\\code\\x.ts' with ${token()}, see https://example.com/a` }), 'win32', windowsHome);
  assert.ok(win32.endsWith(": open '<path>' with <token>, see <url>"), win32);
});

test('only the first line of each text is logged: a failed setup\'s output is on the lines below it', () => {
  const failed = 'step 2 of 3 `RUN ./setup.sh` failed: the command exited with code 1\nDATABASE_URL=postgres://app:hunter2@db/x';
  const line = uiErrorLine(uiError({ request: undefined, title: failed, description: 'why\r\nhunter2' }), 'linux', HOME);
  assert.match(line, /exited with code 1: why$/);
  assert.ok(!line.includes('hunter2'), line);
});

test('the request keeps two segments, with no query, no fragment and no token', () => {
  const requestOf = (path: string): string | undefined => / request=(\S*) /.exec(uiErrorLine(uiError({ request: { path, status: 500 } }), 'linux', HOME))?.[1];
  assert.equal(requestOf('/activities/a1/secret-file?q=secret#secret'), '/activities/a1');
  assert.equal(requestOf('/tasks?q=secret'), '/tasks');
  assert.equal(requestOf(`/tasks/${token()}`), '/tasks/<token>');
  assert.equal(requestOf(`/tasks/${'x'.repeat(300)}`)?.length, 120);
});

test('a malformed body is a 400 and writes nothing', async (t) => {
  const { log, lines } = fakeLog();
  const post = await routes(t, log);
  const bad: unknown[] = [
    [], {}, { ...uiError(), title: 1 }, { ...uiError(), description: undefined }, { ...uiError(), window: 'other' }, { ...uiError(), origin: 'a b' },
    { ...uiError(), origin: '' }, { ...uiError(), origin: 'x'.repeat(121) }, { ...uiError(), at: 'yesterday' }, { ...uiError(), at: '2026-12-30' }, { ...uiError(), at: 5 },
    { ...uiError(), request: null }, { ...uiError(), request: { path: 'tasks', status: 409 } }, { ...uiError(), request: { path: '/a b', status: 409 } },
    { ...uiError(), request: { path: '/tasks/a\u0000status=200', status: 409 } }, { ...uiError(), request: { path: '/tasks/\u202ea', status: 409 } },
    { ...uiError(), request: { path: '/tasks', status: 99 } }, { ...uiError(), request: { path: '/tasks', status: 600 } }, { ...uiError(), request: { path: '/tasks', status: '409' } },
  ];
  for (const body of bad) assert.deepEqual(await post(body), [400, { error: 'body must be a UI error' }], JSON.stringify(body));
  assert.deepEqual(lines, []);
});

test('in hive.log a text with line breaks is one line, and a very long one is cut after the origin, whatever the level', async (t) => {
  const home = await tempDir(t, 'ui-errors-');
  const post = await routes(t, createLogger(home, 'warn', { stderr: () => undefined }));
  await post(uiError({ description: 'first\u2028second' })); // a separator no first-line cut sees: the logger's own cleaning
  await post(uiError({ title: 'x'.repeat(5000) }));
  const lines = (await readFile(join(home, LOG_FILE), 'utf8')).trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], / ERROR ui\.error window=main .*: the task is already running: first second$/);
  assert.match(lines[1], / ERROR ui\.error window=main from=components\/run-refusal-toast /);
  assert.ok(lines[1].length < 1100, `${lines[1].length} characters`);
});

test('the daemon answers it in setup mode, and refuses it without x-hive-ui', async (t) => {
  const home = await tempDir(t, 'ui-errors-home-');
  const { log, lines } = fakeLog();
  const server = createServer({ home, log, secret: SECRET, credentialsEnv: { XDG_CONFIG_HOME: await tempDir(t, 'ui-errors-cfg-') } });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const post = (headers: Record<string, string>): Promise<Response> =>
    hiveFetch(`http://127.0.0.1:${port}/ui-errors`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(uiError()) });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ 'x-hive-ui': '1' })).status, 200);
  assert.equal(lines.filter((line) => line.startsWith('ERROR ui.error ')).length, 1);
});
```

In `test/server-facts.test.ts`, after `app.post('/view-state/:key', ok);` (line 242) add the route, and after `await call('POST', '/view-state/dock');` (line 258) add the call. The expected records stay as they are, which is the assertion:

```ts
  app.post('/ui-errors', ok);
```

```ts
  await call('POST', '/ui-errors'); // an error shown is no action of the user's
```

In `test/benchmark/run-mode.test.ts`, after line 92 (`app.post('/report', …)`) add:

```ts
  app.post('/ui-errors', (_req, res) => void res.json({ ok: true }));
```

and after the `POST /report is no viewer write` test (it ends at line 220) add:

```ts
test('POST /ui-errors is no viewer write: a frozen run lets it through and an open one records nothing for it', async (t) => {
  const frozen = await runApp(t, true);
  assert.equal(await post(frozen.base, '/ui-errors', VIEWER), 200);
  assert.deepEqual(await settled(frozen.recorder, 1), []);
  const open = await runApp(t);
  assert.equal(await post(open.base, '/ui-errors', VIEWER), 200);
  assert.equal(await post(open.base, '/tasks/RUN-AB12-3/approve', VIEWER), 200); // the one that counts, last
  assert.deepEqual(await settled(open.recorder, 1), [entry('POST /tasks/:id/approve', '/tasks/RUN-AB12-3/approve')]);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec tsc && node --test dist/test/server-ui-errors.test.js`
Expected: FAIL, `tsc` cannot find module `../src/server-ui-errors.js`

- [ ] **Step 3: Write the implementation**

Create `src/ui-errors.ts`:

```ts
// An error toast as the page reports it to hive.log. Pure, no Node import: the page and the server share it.
import { maskTokens } from './report-mask.js';

export const UI_ERRORS_PATH = '/ui-errors';
const REQUEST_MAX = 120; // characters of the request's path a report carries

/** The request whose refusal the toast shows. */
export interface FailedRequest { path: string; status: number }

/** One error toast shown. A title or a description that is not text is ''. origin: the module under src/ui that raised it, `unknown` when no
 * build stamped it. at: ISO, when it was shown, since a report can arrive long after. */
export interface UiError {
  title: string;
  description: string;
  window: 'main' | 'detached';
  origin: string;
  at: string;
  request?: FailedRequest;
}

// Both below run on the page, before a report is sent or stored, and again on the server, so no client can skip them

/** All a report keeps of a text: a failed setup's or teardown's output follows the first line, and is never logged (#299, #654). */
export const firstLine = (text: string): string => text.split(/[\r\n]/, 1)[0] ?? '';

/** All a report keeps of a request's path. Two segments name the route and its id; what follows, and the query, can carry a file or the user's
 * text. Not through maskPaths, which would read the whole path as one of the disk's. */
export function requestLabel(path: string): string {
  const segments = (path.split(/[?#]/, 1)[0] ?? '').split('/').slice(1, 3);
  return maskTokens(`/${segments.join('/')}`).slice(0, REQUEST_MAX);
}
```

Create `src/server-ui-errors.ts`:

```ts
import type { Express, Request, Response } from 'express';
import { maskPaths } from './home-log.js';
import type { Logger } from './log.js';
import { maskTokens } from './report-mask.js';
import { isJsonObject } from './state-guards.js';
import { type FailedRequest, firstLine, requestLabel, UI_ERRORS_PATH, type UiError } from './ui-errors.js';

const HTTP_BAD_REQUEST = 400;
const STATUS_MIN = 100;
const STATUS_MAX = 599;
const WINDOWS: readonly unknown[] = ['main', 'detached'];
const ORIGIN = /^[\w./-]{1,120}$/;
const PATH = /^\/[\x21-\x7e]*$/; // a space, or a control the logger turns into one, would let a path read as the line's next field
const BAD_BODY = 'body must be a UI error';
const NO_TEXT = '(no text)';

export interface UiErrorRouteDeps {
  log: Pick<Logger, 'record'>;
  platform: NodeJS.Platform; // maskPaths' platform, read at the call site (#655)
  userHome: string; // maskPaths' home
}

const isIsoDate = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value; // toISOString throws for an invalid date
};

const isStatus = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= STATUS_MIN && value <= STATUS_MAX;

const isRequest = (value: unknown): value is FailedRequest => isJsonObject(value) && typeof value.path === 'string' && PATH.test(value.path) && isStatus(value.status);

const isUiError = (body: unknown): boolean =>
  isJsonObject(body) && typeof body.title === 'string' && typeof body.description === 'string' && WINDOWS.includes(body.window)
  && typeof body.origin === 'string' && ORIGIN.test(body.origin) && isIsoDate(body.at) && (body.request === undefined || isRequest(body.request));

/** The hive.log line of an error toast. The origin comes before the text, since the logger cuts a long line at its end. */
export function uiErrorLine(error: UiError, platform: NodeJS.Platform, userHome: string): string {
  const { title, description, window, origin, at, request } = error;
  const failed = request === undefined ? '' : ` request=${requestLabel(request.path)} status=${request.status}`;
  const text = [title, description].map(firstLine).filter((part) => part !== '').join(': ') || NO_TEXT;
  return `ui.error window=${window} from=${origin}${failed} shown=${at}: ${maskPaths(maskTokens(text), platform, userHome)}`;
}

/** POST /ui-errors: one hive.log line per error toast shown, masked here so no page can skip it. Outside requireLive: setup mode shows errors
 * too. record, not error: the line is for the file, with no echo on stderr. */
export function registerUiErrorRoutes(app: Express, { log, platform, userHome }: UiErrorRouteDeps): void {
  app.post(UI_ERRORS_PATH, (req: Request, res: Response) => {
    if (!isUiError(req.body)) return void res.status(HTTP_BAD_REQUEST).json({ error: BAD_BODY });
    log.record('error', uiErrorLine(req.body as UiError, platform, userHome));
    res.json({ ok: true });
  });
}
```

In `src/server.ts`, add to the imports, after the `./server-telemetry.js` one (line 162):

```ts
import { registerUiErrorRoutes } from './server-ui-errors.js';
```

and right after the closing `});` of `registerReportRoutes(app, {` (line 1751):

```ts
  registerUiErrorRoutes(app, { log, platform: process.platform, userHome: homedir() }); // also in setup mode, as /report
```

In `src/server-facts.ts`, import `UI_ERRORS_PATH` and replace lines 41-42:

```ts
import { UI_ERRORS_PATH } from './ui-errors.js';
```

```ts
// Layout and filter writes (#484) and the error toasts' reports: the UI's, but no intervention, and the first are frequent enough to crowd
// facts.jsonl's rotation
const NOT_ACTIONS: readonly string[] = ['/view-state/:key', UI_ERRORS_PATH];
```

In `src/benchmark/run-mode.ts`, import it and replace `isViewerWrite` with its comment:

```ts
import { UI_ERRORS_PATH } from '../ui-errors.js';
```

```ts
// What the user did in the run's window. The viewer's page authenticates with its HttpOnly cookie and cannot send x-hive-secret, which a
// worker, the CLI, the menu bar and the main Hive always send. The view state is the window's layout, the hooks are the workers', POST
// /report is a read (#736) and POST /ui-errors logs a toast the page showed, so none is the user's act
const isViewerWrite = (req: Request): boolean =>
  WRITE_METHODS.includes(req.method) && req.header(SECRET_HEADER) === undefined && !req.path.startsWith(HOOKS_PREFIX)
  && !req.path.startsWith(VIEW_STATE_PREFIX) && req.path !== REPORT_PATH && req.path !== UI_ERRORS_PATH;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui-errors.ts src/server-ui-errors.ts src/server.ts src/server-facts.ts src/benchmark/run-mode.ts test/server-ui-errors.test.ts test/server-facts.test.ts test/benchmark/run-mode.test.ts
git commit -m "feat: log a UI error to hive.log through POST /ui-errors"
```

</details>

### Task 2: The page reporter and its queue

<details>
<summary>Task 2: The page reporter and its queue</summary>

**Files:**
- Create: `src/ui/lib/failed-requests.ts`, `src/ui/lib/ui-error-log.ts`
- Modify: `src/ui/lib/api.ts:1-14` (`parseJson`) and `src/ui/lib/api.ts:30-36` (`gated`), `test/ui/setup.ts:43`
- Test: `test/ui/failed-requests.test.tsx`, `test/ui/ui-error-log.test.tsx` (new), `test/ui/api-write-gate.test.tsx`

**Interfaces:**
- Consumes: `UI_ERRORS_PATH`, `FailedRequest`, `UiError`, `firstLine`, `requestLabel` from `src/ui-errors.ts`; `maskTokens(text: string): string` from `src/report-mask.ts` (it imports only types, so it is safe in the page).
- Produces: `noteFailure(message: string, request: FailedRequest): void`, `failureOf(text: string): FailedRequest | undefined`, `resetFailures(): void` from `src/ui/lib/failed-requests.ts`; `reportUiError(error: UiError): Promise<void>`, `flushUiErrors(): Promise<void>`, `resetUiErrors(): void` from `src/ui/lib/ui-error-log.ts`. Both promises never reject. `test/ui/setup.ts` replaces that last module with `vi.fn` stubs in every test file but its own.

- [ ] **Step 1: Write the failing tests**

Create `test/ui/failed-requests.test.tsx`:

```tsx
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { postJson } from '@/lib/api';
import { failureOf, noteFailure, resetFailures } from '@/lib/failed-requests';
import { jsonResponse } from '../fakes';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(() => { resetFailures(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test('failureOf answers the newest request that failed with that very text', () => {
  noteFailure('boom', { path: '/a', status: 500 });
  noteFailure('boom', { path: '/b', status: 409 });
  noteFailure('other', { path: '/c', status: 400 });
  expect(failureOf('boom')).toEqual({ path: '/b', status: 409 });
  expect(failureOf('boo')).toBeUndefined();
  expect(failureOf('')).toBeUndefined();
});

test('a failure older than 10 seconds, or behind 20 newer ones, is forgotten', () => {
  noteFailure('old', { path: '/a', status: 500 });
  vi.setSystemTime(Date.now() + 10_000);
  expect(failureOf('old')).toEqual({ path: '/a', status: 500 });
  vi.setSystemTime(Date.now() + 1);
  expect(failureOf('old')).toBeUndefined();
  noteFailure('first', { path: '/a', status: 500 });
  for (let i = 0; i < 20; i += 1) noteFailure(`n${i}`, { path: '/n', status: 500 });
  expect(failureOf('first')).toBeUndefined();
});

test('a refused request is noted with its path, without the query, and its status; one whose answer names no URL is not', async () => {
  const refused = Object.defineProperty(jsonResponse({ error: 'already running' }, 409), 'url', { value: 'http://127.0.0.1:4000/tasks/local%3A2?x=1' });
  vi.stubGlobal('fetch', vi.fn(async () => refused));
  await expect(postJson('/tasks/local%3A2')).rejects.toThrow('already running');
  expect(failureOf('already running')).toEqual({ path: '/tasks/local%3A2', status: 409 });
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'no url' }, 500)));
  await expect(postJson('/tasks')).rejects.toThrow('no url');
  expect(failureOf('no url')).toBeUndefined();
});
```

Create `test/ui/ui-error-log.test.tsx`:

```tsx
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushUiErrors, reportUiError, resetUiErrors } from '@/lib/ui-error-log';
import type { UiError } from '../../src/ui-errors';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/ui-error-log', async (importOriginal) => importOriginal()); // test/ui/setup.ts replaces it in every other file

const PREFIX = 'hive.ui-error.';
const START = Date.UTC(2026, 11, 30, 14, 0, 0);
const error = (title: string, over: Partial<UiError> = {}): UiError =>
  ({ title, description: '', window: 'main', origin: 'app-setup', at: new Date(START).toISOString(), ...over });
const at = (n: number): string => new Date(START + n).toISOString();
const ok = async (): Promise<Response> => jsonResponse({ ok: true });
const down = async (): Promise<Response> => { throw new TypeError('Failed to fetch'); };
const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(ok);
const sent = (): UiError[] => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as UiError);
const queued = (): UiError[] => Object.keys(localStorage).filter((key) => key.startsWith(PREFIX)).sort().map((key) => JSON.parse(localStorage.getItem(key) ?? '') as UiError);
const token = (): string => `ghp_${'a1'.repeat(18)}`; // assembled at runtime: no token in a fixture

beforeEach(() => { fetchMock.mockReset().mockImplementation(ok); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); resetUiErrors(); }); // in this order: the last test stubs localStorage away

test('a report goes out at once, outliving the page, and leaves nothing behind', async () => {
  await reportUiError(error('boom'));
  expect(fetchMock).toHaveBeenCalledWith('/ui-errors', expect.objectContaining({ method: 'POST', keepalive: true }));
  expect(sent()).toEqual([error('boom')]);
  expect(queued()).toEqual([]);
});

test('an unreachable server or a 403 keeps the report; a flush then sends each once, in order', async () => {
  fetchMock.mockImplementation(down);
  await reportUiError(error('first', { at: at(1) }));
  fetchMock.mockImplementation(async () => jsonResponse({ error: 'forbidden' }, 403));
  await reportUiError(error('second', { at: at(2), window: 'detached' }));
  expect(queued().map((e) => e.title)).toEqual(['first', 'second']);
  await flushUiErrors(); // still 403: the first one stops it, and both stay
  expect(queued().map((e) => e.title)).toEqual(['first', 'second']);
  fetchMock.mockReset().mockImplementation(ok);
  await Promise.all([flushUiErrors(), flushUiErrors()]);
  expect(sent().map((e) => [e.title, e.window])).toEqual([['first', 'main'], ['second', 'detached']]);
  expect(queued()).toEqual([]);
});

test('a report that gets through sends what was waiting', async () => {
  fetchMock.mockImplementationOnce(down);
  await reportUiError(error('waiting'));
  await reportUiError(error('through', { at: at(1) }));
  expect(sent().map((e) => e.title)).toEqual(['waiting', 'through', 'waiting']);
  expect(queued()).toEqual([]);
});

test('any other refusal drops the report, since it would be refused again', async () => {
  fetchMock.mockImplementation(async () => jsonResponse({ error: 'body must be a UI error' }, 400));
  await reportUiError(error('bad'));
  expect(queued()).toEqual([]);
});

test('the queue holds 200: the 201st drops the oldest', async () => {
  fetchMock.mockImplementation(down);
  for (let i = 0; i <= 200; i += 1) await reportUiError(error(`n${i}`, { at: at(i) }));
  expect(queued()).toHaveLength(200);
  expect(queued()[0]?.title).toBe('n1');
});

test('an unreadable entry is removed unsent, and the ones behind it still go', async () => {
  localStorage.setItem(`${PREFIX}${at(0)}.a`, '{');
  localStorage.setItem(`${PREFIX}${at(1)}.b`, '5');
  localStorage.setItem(`${PREFIX}${at(2)}.c`, JSON.stringify(error('good')));
  await flushUiErrors();
  expect(sent()).toEqual([error('good')]);
  expect(queued()).toEqual([]);
});

test('a token is masked before it is stored, one across the cut included, and each text is cut to 1000 characters', async () => {
  fetchMock.mockImplementation(down);
  // the raw token spans characters 990 to 1030; masked, 998 characters end with it and two more fit
  await reportUiError(error(`sent with ${token()}`, { description: `${'x'.repeat(989)} ${token()} ${'y'.repeat(100)}` }));
  const [entry] = queued();
  expect(entry?.title).toBe('sent with <token>');
  expect(entry?.description).toHaveLength(1000);
  expect(entry?.description.endsWith(' <token> yy')).toBe(true);
  expect(JSON.stringify(queued())).not.toContain('ghp_');
});

test('neither the wire nor the queue holds a text\'s lines below the first, nor a request\'s third segment', async () => {
  fetchMock.mockImplementation(down);
  await reportUiError(error('setup failed\nPASSWORD=hunter2', { description: 'why\nhunter2', request: { path: '/worktrees/ws/slug/remove', status: 500 } }));
  const safe = error('setup failed', { description: 'why', request: { path: '/worktrees/ws', status: 500 } });
  expect(sent()).toEqual([safe]);
  expect(queued()).toEqual([safe]);
});

test('storage or a fetch that throws never reaches the caller', async () => {
  fetchMock.mockImplementation(() => { throw new Error('no network'); });
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  await expect(reportUiError(error('boom'))).resolves.toBeUndefined();
  setItem.mockRestore();
  vi.stubGlobal('localStorage', undefined);
  await expect(flushUiErrors()).resolves.toBeUndefined();
});
```

Append to `test/ui/api-write-gate.test.tsx`:

```tsx
test('POST /ui-errors never asks the run-mode gate: the page reports a toast, the user did nothing', async () => {
  vi.stubGlobal('fetch', fetchMock);
  const ask = vi.fn(async () => undefined);
  const written = vi.fn();
  setWriteGate({ ask, written });
  await sendJson('POST', '/ui-errors', {});
  expect(ask).not.toHaveBeenCalled();
  expect(written).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/ui/failed-requests.test.tsx test/ui/ui-error-log.test.tsx test/ui/api-write-gate.test.tsx`
Expected: FAIL, `@/lib/failed-requests` and `@/lib/ui-error-log` do not resolve, and the gate test sees `ask` called

- [ ] **Step 3: Write the implementation**

Create `src/ui/lib/failed-requests.ts`:

```ts
// The requests that just failed, by the message their caller was given. A toast shows that message and nothing else of the request, so this is
// how its report names it: actions share one toast helper, whose module alone says nothing.
import type { FailedRequest } from '../../ui-errors.js';

const KEPT = 20;
const FRESH_MS = 10_000; // a toast follows its failure at once: an older one with the same words is another failure

interface Failure { message: string; request: FailedRequest; at: number }
let failures: readonly Failure[] = [];

export function noteFailure(message: string, request: FailedRequest): void {
  failures = [...failures, { message, request, at: Date.now() }].slice(-KEPT);
}

/** The newest fresh request that failed with exactly `text`. */
export function failureOf(text: string): FailedRequest | undefined {
  if (text === '') return undefined;
  const oldest = Date.now() - FRESH_MS;
  return failures.filter((failure) => failure.message === text && failure.at >= oldest).at(-1)?.request;
}

/** Tests only: no failure noted. */
export function resetFailures(): void {
  failures = [];
}
```

In `src/ui/lib/api.ts`, replace the head of the file up to the end of `parseJson`:

```ts
// Thin fetch + JSON wrappers shared by every UI action. No DOM beyond fetch/Response, so node:test imports it from dist/src/ui/lib.
import { UI_ERRORS_PATH } from '../../ui-errors.js';
import { t } from '../i18n.js';
import { noteFailure } from './failed-requests.js';

export async function parseJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({ error: res.statusText }))) as T & { error?: string; code?: unknown; workspace?: unknown };
  if (res.ok) return data;
  // #748: a gone workspace is worded here, in the page's language, never with the server's English sentence
  const message = data.code === 'workspace_gone' && typeof data.workspace === 'string' ? t('refusal.workspace_gone', { name: data.workspace }) : (data.error ?? res.statusText);
  if (URL.canParse(res.url)) noteFailure(message, { path: new URL(res.url).pathname, status: res.status }); // for the report of the toast that shows it
  // the status, for a caller that tells refusals apart; the refusal's code too when the route names one (#797),
  // and the whole body for a refusal that carries more than its words (#686: a failed field write's re-read item)
  throw Object.assign(new Error(message), { status: res.status, body: data, ...(typeof data.code === 'string' ? { code: data.code } : {}) });
}
```

and replace `gated` with its doc comment:

```ts
/** `send` behind the gate (#469). No gate, the view state, POST /report (#736) or a toast's own report: at once, in the same tick, as every
 * write went out before run mode. */
export function gated<T>(path: string, send: () => Promise<T>): Promise<T> {
  const gate = writeGate;
  if (gate === undefined || path.startsWith(VIEW_STATE_PREFIX) || path === REPORT_PATH || path === UI_ERRORS_PATH) return send();
  return gate.ask(path).then(() => send().finally(() => gate.written()));
}
```

Create `src/ui/lib/ui-error-log.ts`:

```ts
// The error toasts' way to hive.log: POST /ui-errors, and a queue for what the daemon could not take. A restarted daemon has a new secret, so
// every open page gets 403, and the app reloads the main window only: localStorage outlives that reload and is shared by the windows of a port,
// so any of them sends what the others left. ponytail: a daemon back on another port leaves the entries on the old one's origin; main.ts would
// have to carry them over, if that loss ever matters. Nothing here raises a toast or rejects: a report about a report would loop.
import { maskTokens } from '../../report-mask.js';
import { firstLine, requestLabel, UI_ERRORS_PATH, type UiError } from '../../ui-errors.js';
import { postJson } from './api.js';

const KEY_PREFIX = 'hive.ui-error.';
const QUEUE_MAX = 200;
const TEXT_MAX = 1000; // what a hive.log line holds; a browser refuses a keepalive body over about 64 KiB
const HTTP_FORBIDDEN = 403;
const RADIX = 36;

type Outcome = 'sent' | 'dropped' | 'waiting';
let isFlushing = false;

// Masked before it is cut, or a token across the cut would leave its head
const safeText = (text: string): string => maskTokens(firstLine(text)).slice(0, TEXT_MAX);
const safeError = (error: UiError): UiError => ({
  ...error, title: safeText(error.title), description: safeText(error.description),
  ...(error.request === undefined ? {} : { request: { ...error.request, path: requestLabel(error.request.path) } }),
});
const queuedKeys = (): string[] => Object.keys(localStorage).filter((key) => key.startsWith(KEY_PREFIX)).sort();

// One key per entry, so two windows never overwrite each other's; the time first, so the keys sort by it
const keyOf = (error: UiError): string => `${KEY_PREFIX}${error.at}.${Math.random().toString(RADIX).slice(2)}`;

function enqueue(key: string, error: UiError): void {
  try {
    localStorage.setItem(key, JSON.stringify(error));
    for (const old of queuedKeys().slice(0, -QUEUE_MAX)) localStorage.removeItem(old);
  } catch {
    // storage full or off: the toast was shown, and only its line is lost
  }
}

// Out of the queue before it is sent, so another window does not send it too
function take(key: string): UiError | undefined {
  const raw = localStorage.getItem(key);
  localStorage.removeItem(key);
  try {
    const entry: unknown = JSON.parse(raw ?? 'null');
    return typeof entry === 'object' && entry !== null ? (entry as UiError) : undefined; // the server checks its fields
  } catch {
    return undefined;
  }
}

async function deliver(error: UiError): Promise<Outcome> {
  try {
    await postJson(UI_ERRORS_PATH, error, { keepalive: true });
    return 'sent';
  } catch (err) {
    const status = (err as { status?: unknown } | null)?.status;
    return typeof status === 'number' && status !== HTTP_FORBIDDEN ? 'dropped' : 'waiting'; // any other refusal would come again
  }
}

/** Sends what is waiting, oldest first, and stops at the first one that still cannot go. Never rejects. */
export async function flushUiErrors(): Promise<void> {
  if (isFlushing) return;
  isFlushing = true;
  try {
    for (const key of queuedKeys()) {
      const entry = take(key);
      if (entry === undefined || (await deliver(entry)) !== 'waiting') continue;
      enqueue(key, entry);
      return;
    }
  } catch {
    // no storage: nothing was queued
  } finally {
    isFlushing = false;
  }
}

/** Reports an error toast just shown. Never rejects. */
export async function reportUiError(error: UiError): Promise<void> {
  const safe = safeError(error);
  const outcome = await deliver(safe);
  if (outcome === 'waiting') enqueue(keyOf(safe), safe);
  if (outcome === 'sent') await flushUiErrors();
}

/** Tests only: nothing waiting. */
export function resetUiErrors(): void {
  isFlushing = false;
  for (const key of queuedKeys()) localStorage.removeItem(key);
}
```

In `test/ui/setup.ts`, after the `vi.mock('@/hooks/use-timeline', …)` line, add:

```ts
// An error toast reports itself to POST /ui-errors: that request would shift the fetch counts and mockImplementationOnce chains of the many files
// that stub fetch and let the real toast run. ui-error-log's own test takes the real one
vi.mock('@/lib/ui-error-log', () => ({ reportUiError: vi.fn(async () => undefined), flushUiErrors: vi.fn(async () => undefined), resetUiErrors: vi.fn() }));
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/lib/failed-requests.ts src/ui/lib/api.ts src/ui/lib/ui-error-log.ts test/ui/setup.ts test/ui/failed-requests.test.tsx test/ui/ui-error-log.test.tsx test/ui/api-write-gate.test.tsx
git commit -m "feat: report UI errors from the page, queued while the daemon is away"
```

</details>

### Task 3: Error toasts that stay, copy and report

<details>
<summary>Task 3: Error toasts that stay, copy and report</summary>

**Files:**
- Create: `src/ui/lib/copy-error-button.ts`
- Modify: `src/ui/lib/toast.ts` (whole file), `src/ui/i18n.ts:35` and `src/ui/i18n.ts:4471`, `src/ui/components/ReportDialog.tsx:37-45` (`copyReport`)
- Test: `test/ui/copy-error-button.test.tsx` (new), `test/ui/toast.test.tsx`, `test/ui/ReportDialog.test.tsx:146`

**Interfaces:**
- Consumes: `failureOf(text: string): FailedRequest | undefined`, `noteFailure(message: string, request: FailedRequest): void` and `resetFailures(): void` from `src/ui/lib/failed-requests.ts`; `reportUiError(error: UiError): Promise<void>` from `src/ui/lib/ui-error-log.ts`, which `test/ui/setup.ts` replaces with a `vi.fn` in every test file but its own; `UiError` from `src/ui-errors.ts`.
- Produces: `toastFrom(origin: string): typeof base` and `toast = toastFrom('unknown')` from `src/ui/lib/toast.ts`, where `base` is sonner's `toast`; `ERROR_TOAST_MS = 15_000`; `CopyErrorButton({ text }: { text: string }): ReactElement`.

- [ ] **Step 1: Write the failing tests**

Create `test/ui/copy-error-button.test.tsx`:

```tsx
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Toaster } from '@/components/ui/sonner';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';

const writeText = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  setLanguage('en');
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
// sonner keeps its toasts outside React: one left open would show in the next test
afterEach(() => { act(() => { toast.dismiss(); }); });

test('the copy button copies the title and the description, says so, and the toast stays', async () => {
  const onDismiss = vi.fn();
  render(<Toaster />);
  act(() => { toast.error('Could not start', { description: 'spawn ENOENT', onDismiss }); });
  fireEvent.click(await screen.findByRole('button', { name: 'copy' }));
  expect(await screen.findByRole('button', { name: 'copied' })).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith('Could not start\nspawn ENOENT');
  expect(screen.getByText('Could not start')).toBeInTheDocument();
  expect(onDismiss).not.toHaveBeenCalled();
});

test('a clipboard that refuses shows on the button, with no other toast', async () => {
  writeText.mockRejectedValue(new Error('denied'));
  render(<Toaster />);
  act(() => { toast.error('boom'); });
  fireEvent.click(await screen.findByRole('button', { name: 'copy' }));
  expect(await screen.findByRole('button', { name: 'could not copy' })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1); // one per toast
});

test('the mark goes back to copy after 2 seconds', async () => {
  render(<Toaster />);
  act(() => { toast.error('boom'); });
  fireEvent.click(await screen.findByRole('button', { name: 'copy' }));
  await screen.findByRole('button', { name: 'copied' });
  expect(await screen.findByRole('button', { name: 'copy' }, { timeout: 4000 })).toBeInTheDocument();
});
```

In `test/ui/toast.test.tsx`, replace lines 1-22 (the imports, the mock, the constants and the hooks) with:

```tsx
import { isValidElement, type MouseEvent } from 'react';
import { type Action, toast as sonner } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { noteFailure, resetFailures } from '@/lib/failed-requests';
import { refusalToast } from '@/lib/refusal-toast';
import { readOpenReport, resetReport } from '@/lib/report-store';
import { toast, toastFrom } from '@/lib/toast';
import { reportUiError } from '@/lib/ui-error-log';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(() => 1), { error: vi.fn(() => 2), success: vi.fn(() => 3) }) }));

const CLICK = {} as MouseEvent<HTMLButtonElement>;
const lastData = () => vi.mocked(sonner.error).mock.calls.at(-1)?.[1];
const lastReport = () => vi.mocked(reportUiError).mock.calls.at(-1)?.[0];

beforeEach(() => {
  setLanguage('en');
  vi.clearAllMocks();
});
afterEach(() => {
  resetReport();
  resetFailures();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
});
```

and append:

```tsx
test('an error stays 15 seconds with a close and a copy button; what the call sets wins', () => {
  toast.error('boom');
  expect(lastData()).toMatchObject({ duration: 15_000, closeButton: true });
  expect(isValidElement(lastData()?.cancel)).toBe(true);
  const own: Action = { label: 'undo', onClick: vi.fn() };
  toast.error('boom', { duration: Number.POSITIVE_INFINITY, closeButton: false, cancel: own });
  expect(lastData()).toMatchObject({ duration: Number.POSITIVE_INFINITY, closeButton: false });
  expect(lastData()?.cancel).toBe(own);
  toast.error('boom', { cancel: null });
  expect(lastData()?.cancel).toBeNull();
});

test('every error is reported with its texts, its module, its window and its time', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-30T14:32:08.101Z'));
  expect(toastFrom('hooks/use-review').error('failed', { description: 'why' })).toBe(2);
  expect(lastReport()).toEqual({ title: 'failed', description: 'why', window: 'main', origin: 'hooks/use-review', at: '2026-12-30T14:32:08.101Z' });
  window.history.replaceState(null, '', '/?window=w1&activity=a1');
  toast.error('failed');
  expect(lastReport()).toMatchObject({ description: '', window: 'detached', origin: 'unknown' });
  toast.success('saved');
  expect(reportUiError).toHaveBeenCalledTimes(2);
});

test('a title that is a node is reported as no text, and has nothing to copy', () => {
  toast.error(<b>failed</b>);
  expect(lastReport()).toMatchObject({ title: '', description: '' });
  expect(lastData()?.cancel).toBeUndefined();
});

test('a toast that shows a request\'s refusal carries the request, from its title or its description', () => {
  noteFailure('already running', { path: '/tasks/a', status: 409 });
  toast.error('already running');
  expect(lastReport()?.request).toEqual({ path: '/tasks/a', status: 409 });
  toast.error('Could not start', { description: 'already running' });
  expect(lastReport()?.request).toEqual({ path: '/tasks/a', status: 409 });
  toast.error('another');
  expect(lastReport()).not.toHaveProperty('request');
});
```

In `test/ui/ReportDialog.test.tsx:146`, the refusal's expected arguments become:

```tsx
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('the clipboard refused the report', { action: null, cancel: null }));
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/ui/toast.test.tsx test/ui/copy-error-button.test.tsx test/ui/ReportDialog.test.tsx`
Expected: FAIL, `toastFrom is not a function`, no button named `copy`, and `{ action: null }` without `cancel`

- [ ] **Step 3: Write the implementation**

In `src/ui/i18n.ts`, add after the English `'report.action'` line (35):

```ts
  'toast.copyFailed': 'could not copy', // the mark on an error toast's copy button: a toast about a toast could loop
```

and after the Portuguese one, `'report.action': 'reportar…',` (4471, now 4472):

```ts
  'toast.copyFailed': 'não foi possível copiar',
```

Create `src/ui/lib/copy-error-button.ts`:

```ts
// An error toast's copy button. createElement, not JSX: toast.ts is compiled by the root tsc too, which takes no .tsx. It imports nothing that
// imports toast.ts, and says a refusal on itself, since a toast about a toast could loop.
import { Check, Copy, X } from 'lucide-react';
import { createElement, type ReactElement, useEffect, useState } from 'react';
import { t } from '../i18n.js';

const MARK_MS = 2000;
const ICON = { idle: Copy, copied: Check, failed: X } as const;
const LABEL = { idle: 'detail.copy', copied: 'detail.copied', failed: 'toast.copyFailed' } as const;
const CLASS = 'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';
// sonner starts a swipe on a pointer that goes down on anything but a BUTTON, the icon included
const ICON_CLASS = 'pointer-events-none size-3.5';

/** Copies `text`. An element in sonner's cancel slot, so a click leaves the toast open, which a plain cancel would close. */
export function CopyErrorButton({ text }: { text: string }): ReactElement {
  const [mark, setMark] = useState<keyof typeof ICON>('idle');
  useEffect(() => {
    if (mark === 'idle') return undefined;
    const timer = setTimeout(() => setMark('idle'), MARK_MS);
    return () => clearTimeout(timer);
  }, [mark]);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setMark('copied');
    } catch {
      setMark('failed');
    }
  };
  const label = t(LABEL[mark]);
  return createElement(
    'button', { type: 'button', className: CLASS, 'aria-label': label, title: label, onClick: () => void copy() },
    createElement(ICON[mark], { className: ICON_CLASS, 'aria-hidden': true }),
  );
}
```

Replace `src/ui/lib/toast.ts` with:

```ts
// sonner's toast with error wrapped (#736, decision 2): every error toast, present and future, offers to report itself, stays long enough to be
// read, can be copied and leaves a line in hive.log, with no monkeypatch of the library. Every src/ui module imports toast from here, never
// from sonner, and in this one form: `import { toast } from '…/toast'`, so the build can name the module that raised it.
import { createElement } from 'react';
import { type Action, type ExternalToast, toast as base } from 'sonner';
import type { UiError } from '../../ui-errors.js';
import { t } from '../i18n.js';
import { CopyErrorButton } from './copy-error-button.js';
import { failureOf } from './failed-requests.js';
import { openReport, type ReportPrefill } from './report-store.js';
import { reportUiError } from './ui-error-log.js';

type ToastMessage = Parameters<typeof base.error>[0];
const TIME_LENGTH = 8; // HH:MM:SS, the head of Date's toTimeString
/** An error's time on screen: sonner's own is 4 s, a success's. It pauses while hovered and while the page is hidden. */
export const ERROR_TOAST_MS = 15_000;

// A title or description that is a node or a function names nothing a report can carry as text
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const reportAction = (prefill: ReportPrefill): Action => ({ label: t('report.action'), onClick: () => openReport(prefill) });

// A detached window's page has ?window= (main.tsx). No location: node:test imports the modules that import this one
const windowKind = (): UiError['window'] => (typeof location !== 'undefined' && new URLSearchParams(location.search).has('window') ? 'detached' : 'main');

// A call's own action wins (use-decomposition-write's reopen); action: null opts out, as the report's own clipboard refusal does (decision 13).
// The same for cancel, the slot the copy button takes
function optionsOf(prefill: ReportPrefill, data: ExternalToast | undefined): ExternalToast {
  const text = [prefill.title, prefill.description].filter((part) => part !== '').join('\n');
  return {
    duration: ERROR_TOAST_MS, closeButton: true, ...data,
    ...(data?.action === undefined ? { action: reportAction(prefill) } : {}),
    ...(data?.cancel === undefined && text !== '' ? { cancel: createElement(CopyErrorButton, { text }) } : {}),
  };
}

/** The toast of one module, whose path under src/ui goes with every error it raises. The build writes the call, not a person. */
export function toastFrom(origin: string): typeof base {
  const error = (message: ToastMessage, data?: ExternalToast): string | number => {
    const now = new Date();
    const title = textOf(message);
    const description = textOf(data?.description);
    const id = base.error(message, optionsOf({ title, description, at: now.toTimeString().slice(0, TIME_LENGTH) }, data));
    const request = failureOf(title) ?? failureOf(description);
    void reportUiError({ title, description, window: windowKind(), origin, at: now.toISOString(), ...(request === undefined ? {} : { request }) });
    return id;
  };
  return Object.assign((...args: Parameters<typeof base>) => base(...args), base, { error });
}

export const toast: typeof base = toastFrom('unknown');
```

In `src/ui/components/ReportDialog.tsx`, replace `copyReport` with its comment:

```tsx
// decision 13: a refusal toasts with no report action, since the toast must not offer to report its own failure, and no copy button, since the
// clipboard just refused; it rejects so the dialog stays
async function copyReport(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    toast.error(t('report.copyFailed'), { action: null, cancel: null });
    throw err;
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/lib/copy-error-button.ts src/ui/lib/toast.ts src/ui/i18n.ts src/ui/components/ReportDialog.tsx test/ui/copy-error-button.test.tsx test/ui/toast.test.tsx test/ui/ReportDialog.test.tsx
git commit -m "feat: keep error toasts 15 seconds, copyable and logged"
```

</details>

### Task 4: The lost connection

<details>
<summary>Task 4: The lost connection</summary>

**Files:**
- Modify: `src/ui/app-setup.tsx:80` and its imports
- Test: `test/ui/app-setup.test.tsx`

**Interfaces:**
- Consumes: `flushUiErrors(): Promise<void>` from `src/ui/lib/ui-error-log.ts`, a `vi.fn` in this test file because `test/ui/setup.ts` replaces the module.
- Produces: nothing later tasks use.

- [ ] **Step 1: Write the failing test**

In `test/ui/app-setup.test.tsx`, add the import beside the others and replace the toast mock:

```tsx
import { flushUiErrors } from '@/lib/ui-error-log';
```

```tsx
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));
```

and append:

```tsx
test('a lost connection\'s toast leaves when the connection is back, and what waited for it is sent then and on load', () => {
  vi.mocked(flushUiErrors).mockClear();
  vi.mocked(toast.dismiss).mockClear();
  const info = { ...INFO, language: 'en' as const };
  const reload = async () => info;
  const { rerender } = renderHook(({ connected }) => useAppSetup({ info, reload, connected }), { initialProps: { connected: true } });
  expect(flushUiErrors).toHaveBeenCalledTimes(1);
  rerender({ connected: false });
  expect(toast.error).toHaveBeenCalledWith('connection to the Agent Hive lost; reconnecting…', { id: 'disconnected' });
  expect(toast.dismiss).not.toHaveBeenCalled();
  expect(flushUiErrors).toHaveBeenCalledTimes(1);
  rerender({ connected: true });
  expect(toast.dismiss).toHaveBeenCalledWith('disconnected');
  expect(flushUiErrors).toHaveBeenCalledTimes(2);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run test/ui/app-setup.test.tsx`
Expected: FAIL, `flushUiErrors` was called 0 times

- [ ] **Step 3: Write the implementation**

In `src/ui/app-setup.tsx`, add after the `@/lib/trusted-links` import:

```tsx
import { flushUiErrors } from '@/lib/ui-error-log';
```

before `export interface AppSetupInput`:

```tsx
const DISCONNECTED_TOAST = 'disconnected';
```

and replace the line `useEffect(() => { if (!connected) toast.error(t('error.disconnected')); }, [connected]);` with:

```tsx
  // The toast says "reconnecting", so it leaves once that is done. connected starts true: a page that just loaded sends what it, or another
  // window, could not while the daemon was away
  useEffect(() => {
    if (connected) {
      void flushUiErrors();
      return undefined;
    }
    toast.error(t('error.disconnected'), { id: DISCONNECTED_TOAST });
    return () => { toast.dismiss(DISCONNECTED_TOAST); };
  }, [connected]);
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/ui/app-setup.tsx test/ui/app-setup.test.tsx
git commit -m "feat: clear the lost-connection toast and send queued errors on reconnection"
```

</details>

### Task 5: The origin stamped at build

<details>
<summary>Task 5: The origin stamped at build</summary>

**Files:**
- Create: `scripts/toast-origin.mjs`, `scripts/toast-origin.d.mts`
- Modify: `vite.config.ts:1-14`
- Test: `test/toast-origin.test.ts` (new)

**Interfaces:**
- Consumes: `toastFrom(origin: string)` exported by `src/ui/lib/toast.ts`. The server accepts an origin that matches `/^[\w./-]{1,120}$/`.
- Produces: `stampToast(code: string, id: string): string | undefined` and `toastOrigin()`, a vite plugin.

- [ ] **Step 1: Write the failing test**

Create `test/toast-origin.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as ToastOrigin from '../scripts/toast-origin.mjs';

// .mjs files are not copied to dist/: this file, run from dist/test/, climbs back to the repo's scripts/ (#624)
const { stampToast, toastOrigin }: typeof ToastOrigin = await import(new URL('../../scripts/toast-origin.mjs', import.meta.url).href);
const UI = fileURLToPath(new URL('../../src/ui', import.meta.url));

test('both import forms become a toast that names the module, on the same line', () => {
  const code = "import { a } from './a.js';\nimport { toast } from '@/lib/toast';\nimport { b } from './b.js';\n";
  assert.equal(
    stampToast(code, '/repo/src/ui/hooks/use-review.ts'),
    "import { a } from './a.js';\nimport { toastFrom } from '@/lib/toast'; const toast = toastFrom('hooks/use-review');\nimport { b } from './b.js';\n",
  );
  assert.equal(stampToast("import { toast } from './toast.js';\n", '/repo/src/ui/lib/machines.ts'), "import { toastFrom } from './toast.js'; const toast = toastFrom('lib/machines');\n");
});

test('a Windows id, a query and CRLF line ends name the module the same way', () => {
  const stamped = stampToast("import { toast } from '@/lib/toast';\r\nconst x = 1;\r\n", 'C:\\repo\\src\\ui\\components\\DetailMenu.tsx?v=1');
  assert.equal(stamped, "import { toastFrom } from '@/lib/toast'; const toast = toastFrom('components/DetailMenu');\r\nconst x = 1;\r\n");
});

test('the wrapper itself, a module with no toast and one outside src/ui are left alone', () => {
  assert.equal(stampToast("import { toast as base } from 'sonner';", '/repo/src/ui/lib/toast.ts'), undefined);
  assert.equal(stampToast("import { x } from '@/lib/refusal-toast';", '/repo/src/ui/app-setup.tsx'), undefined);
  assert.equal(stampToast("import { toast } from '@/lib/toast';", '/repo/src/other/x.ts'), undefined);
  assert.equal(stampToast("@import './toast';", '/repo/src/ui/index.css'), undefined);
});

test('any other form throws and names the module, so no origin is lost in silence', () => {
  const forms = [
    "import { toast as t } from '@/lib/toast';", "import { ERROR_TOAST_MS, toast } from './toast.js';", 'import { toast } from "@/lib/toast";',
    "export { toast } from './toast.js';", "const m = await import('@/lib/toast');", "import { toast } from '@/lib/toast';\nexport { toast as again } from '@/lib/toast';",
  ];
  for (const code of forms) assert.throws(() => stampToast(code, '/repo/src/ui/lib/x.ts'), /lib\/x must import toast once/, code);
});

test('every module under src/ui that imports toast gets its own path, one the server accepts', () => {
  const files = readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file));
  const stamped = files.flatMap((file) => {
    const code = stampToast(readFileSync(join(UI, file), 'utf8'), join(UI, file));
    return code === undefined ? [] : [{ file, origin: /const toast = toastFrom\('([^']+)'\);/.exec(code)?.[1] ?? '' }];
  });
  assert.ok(stamped.length > 60, `only ${stamped.length} modules`);
  for (const { file, origin } of stamped) {
    assert.equal(origin, file.replaceAll('\\', '/').replace(/\.tsx?$/, ''));
    assert.match(origin, /^[\w./-]{1,120}$/);
  }
});

test('the plugin runs before the TypeScript transform and answers nothing for a module it leaves alone', () => {
  const plugin = toastOrigin();
  assert.equal(plugin.enforce, 'pre');
  assert.equal(plugin.transform('const x = 1;', '/repo/src/ui/a.ts'), undefined);
  assert.match(plugin.transform("import { toast } from '@/lib/toast';", '/repo/src/ui/a.ts')?.code ?? '', /toastFrom\('a'\)/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec tsc && node --test dist/test/toast-origin.test.js`
Expected: FAIL, `tsc` cannot find module `../scripts/toast-origin.mjs`

- [ ] **Step 3: Write the implementation**

Create `scripts/toast-origin.mjs`:

```js
// Names the module behind each error toast in hive.log. The bundle is minified, so a stack says nothing at run time, and an argument at each
// call could be forgotten: the build writes it into the import instead. Only vite.config.ts uses it, so tests see the source as written.
const UI = '/src/ui/';
const SOURCE = /\.tsx?$/;
const WRAPPER = 'lib/toast';
const ANY_IMPORT = /(?:from|import)\s*\(?\s*['"][^'"]*\/toast(?:\.[jt]s)?['"]/g;
const ONE_FORM = /^import \{ toast \} from '([^']*\/toast(?:\.js)?)';$/m;

/** The module's code with its toast stamped; undefined when it imports none. Throws on a form it cannot rewrite. */
export function stampToast(code, id) {
  const path = id.split('?')[0].replaceAll('\\', '/');
  const at = path.lastIndexOf(UI);
  if (at < 0 || !SOURCE.test(path)) return undefined;
  const module = path.slice(at + UI.length).replace(SOURCE, '');
  if (module === WRAPPER) return undefined;
  const imports = code.match(ANY_IMPORT) ?? [];
  if (imports.length === 0) return undefined;
  if (imports.length > 1 || !ONE_FORM.test(code)) {
    throw new Error(`toast-origin: ${module} must import toast once, as: import { toast } from '@/lib/toast';`);
  }
  // On the one line, so every line number of the module holds
  return code.replace(ONE_FORM, (_line, from) => `import { toastFrom } from '${from}'; const toast = toastFrom('${module}');`);
}

/** pre: before the TypeScript transform, which rewrites the imports. */
export function toastOrigin() {
  return {
    name: 'hive:toast-origin',
    enforce: 'pre',
    transform(code, id) {
      const stamped = stampToast(code, id);
      return stamped === undefined ? undefined : { code: stamped, map: null };
    },
  };
}
```

Create `scripts/toast-origin.d.mts`:

```ts
/** Types for scripts/toast-origin.mjs, which vite.config.ts and test/toast-origin.test.ts import. */
export interface ToastOriginPlugin {
  name: string;
  enforce: 'pre';
  transform(code: string, id: string): { code: string; map: null } | undefined;
}

export declare function stampToast(code: string, id: string): string | undefined;
export declare function toastOrigin(): ToastOriginPlugin;
```

In `vite.config.ts`, add after the `import { defineConfig } from 'vite';` line:

```ts
import { toastOrigin } from './scripts/toast-origin.mjs';
```

and replace the `plugins` line:

```ts
  plugins: [toastOrigin(), react(), tailwindcss()],
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS. A change outside `src/` and `test/` runs every test, and the run builds the page with the plugin.

- [ ] **Step 5: Check that the bundle carries the origins**

Run: `grep -rl "hooks/use-review" dist/src/ui/assets --include='*.js'`
Expected: at least one file, left there by the build of step 4. No file means the plugin did not run: check that `toastOrigin()` is first in `plugins`.

- [ ] **Step 6: Commit**

```bash
git add scripts/toast-origin.mjs scripts/toast-origin.d.mts vite.config.ts test/toast-origin.test.ts
git commit -m "feat: name the module behind each logged error toast"
```

</details>

## Self-review notes

Checked by reading only: no code was run, built or type-checked while planning.

- **Spec coverage:** the route, its masking and its exemptions are Task 1; the failed request, the queue and the test stub are Task 2; duration, close, copy, `cancel: null` and the report are Task 3; the lost connection and the flush are Task 4; the origin is Task 5. Hover pause needs no task: sonner 2.0.8 has it.
- **Done items 2 to 5** of the spec need the running app. The build stage's UI check covers them after Task 5; until then a line's origin reads `unknown`, which the server accepts.
- **Consistency:** `toastFrom`, `failureOf`, `noteFailure`, `resetFailures`, `reportUiError`, `flushUiErrors`, `resetUiErrors`, `UI_ERRORS_PATH` and `UiError` have one spelling and one signature across the tasks.
- **Changed after the security review:** only the first line of each text is reported, since a failed setup's output follows it; the page cuts the request's path before it sends or stores it; and a path takes printable ASCII only, as a browser encodes the rest and the logger would turn a control into a space.
- **Assumed:** a queued key ends in `Math.random()` characters rather than a uuid. It only separates two entries of the same millisecond.
- **Assumed:** `test/ui/setup.ts` stubs the reporter for every file, where the spec says the tests that need it mock it. Over 200 files stub `fetch` and let the real toast run, and `use-timeline` is already stubbed there for the same reason.
- **Assumed:** RED steps run a single file, since `pnpm test:affected` builds the page first. Every GREEN step runs the repository's own command.
