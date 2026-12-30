# Error toasts stay long enough to be read, and every one is logged — design

Task: OWJVKK6C-2 (created in the Hive, no issue number).
Extends: the toast wrapper and the report (#736, `src/ui/lib/toast.ts`, `src/server-report.ts`, `src/report-mask.ts`), hive.log and the fact
log (#742, `src/log.ts`, `src/home-log.ts`, `src/facts.ts`), run mode's write gate (#469, #475). Their specs are not in this repository;
this one describes only the delta against the code as it is.

## Problem

An error toast lives sonner's default 4 seconds, as a success does. Once gone, nothing says what failed: `http.error` carries the route and
the status without the words, and an error the UI raises alone reaches no log.

## Approach

Every UI module already imports `toast` from `src/ui/lib/toast.ts`, so both halves are done there, once. `toast.error` gets a 15-second
duration, a close button and a copy button, and hands the shown text to a small reporter. The reporter posts it to a new route,
`POST /ui-errors`, and the server masks it and writes one line in hive.log. Almost no call site changes.

"Where it came from" has two parts:

- **The module that raised the toast.** A small vite plugin stamps it at build time, since the minified bundle's stack names nothing.
- **The failed request**, when the toast's text is that of a request that just failed. Actions sent through `act()` all raise their toast
  from one helper, so the module alone would not tell them apart.

Example line:

```
2026-12-30T14:32:08.120Z ERROR ui.error window=main from=components/run-refusal-toast request=/tasks/local%3A2 status=409 shown=2026-12-30T14:32:08.101Z: the task is already running
```

Rejected: an origin argument at each of about 90 call sites (new calls could forget it, and dozens of tests assert the exact arguments);
the failed request alone (says nothing for a clipboard, bridge or lost-connection error); stack traces (anonymous callbacks, minified).

## Closed decisions

Nobody was available to answer in this run. Every `assumed` row was settled from the task and the code; the approach was weighed by
`hive:architect`.

| Decision | Choice | Reason | Source |
|---|---|---|---|
| Every error toast is logged with its text and its origin | In hive.log, one line per toast shown | The task's requirement | task |
| Duration | 15 s for errors only; a call's own `duration` wins, so the `Infinity` ones stay | No auto-dismiss would pile up stale errors over the page, and the log now keeps what vanished | assumed |
| Pause while hovered | Nothing to build | sonner 2.0.8 already pauses while the toasts are hovered and while the page is hidden | assumed |
| Close button | On for every error toast; a call's own `closeButton` wins | A toast that stays 15 s needs a way out | assumed |
| Copy | An icon button in sonner's `cancel` slot, as a React element; it copies the title, then the description on the next line | A plain `cancel` action always closes the toast, and on a copy failure's toast (`CopyToastHost`) that would also dismiss the failure on the server. The `action` slot is taken by report, retry or reopen | assumed |
| Copy opt-out | A call's own `cancel` wins; `null` removes the button. `ReportDialog`'s clipboard refusal passes `cancel: null` | The clipboard just refused there | assumed |
| A copy that fails | The button itself shows it, never another toast | A toast about a toast could loop | assumed |
| Lost connection | Its toast is dismissed when the same page's connection comes back (a drop with the daemon still up). After a daemon restart the main window's reload clears it; a detached window is not reloaded, as today, and its toast leaves after its 15 s | At 15 s it would go on saying "reconnecting…" after it reconnected. The line stays in the log | assumed |
| Origin | The module path under `src/ui`, stamped at build, plus the failed request's path and status when known | See Approach. The module is precise enough to find the call | assumed |
| Which file | hive.log only, no new fact | `facts.jsonl` (the task's `events.jsonl`, renamed in #93) never holds a text, a path or a link; hive.log is the file people read | assumed |
| `http.error` | Unchanged | A failed route whose error is shown is logged with its words by the new line; one that is not shown is outside this task | assumed |
| What must not be logged | API tokens, links and absolute or home paths, through `maskTokens` then `maskPaths`; a request's query and everything past its second path segment | The existing rules for error text in hive.log. The masking runs on the server, so no client can skip it | assumed |
| Names in the text | Task titles, workspaces and file names inside a message are kept | The task asks for the text; the file is 0600 and local. `POST /report` already masks names in the log it attaches | assumed |
| Server unreachable | The report waits in `localStorage`, shared by the windows on the daemon's port, at most 200 entries (the oldest dropped), its tokens already masked. Any of those windows sends them all: when its page loads, when its connection is back, or after its next report that gets through | The lost-connection toast fires exactly when the post may fail. A restarted daemon has a new secret, so every open page gets 403, and the app reloads only the main window (`refreshMainWindow` in `src/main.ts`). A queue in memory would be wiped by that reload, and one in `sessionStorage` would strand a detached window's entries; from `localStorage` the reloaded main window sends both. A timer would add nothing | assumed |
| Repeats | No folding: the same error shown in two windows is two lines, told apart by `window=` | One line per toast shown is the requirement, and toasts come at a human pace | assumed |
| Recent errors in the app | No list | hive.log answers "what was that error", and the report dialog already attaches its last 200 lines. A list is a new panel nobody has asked for yet | assumed |
| Run mode | The route is neither asked about, refused when frozen, nor recorded as an intervention | Showing an error is not the user's act, as for `/view-state` and `/report` | assumed |

## Configuration

None. The duration is a constant.

## Types

In `src/ui-errors.ts` (pure, no Node import, shared by the page and the server):

```ts
export const UI_ERRORS_PATH = '/ui-errors';
export interface FailedRequest { path: string; status: number }
export interface UiError {
  title: string;            // '' when the toast's title is not text
  description: string;      // '' when absent or not text
  window: 'main' | 'detached';
  origin: string;           // 'hooks/use-review'; 'unknown' for an unstamped module
  at: string;               // ISO, when the toast was shown
  request?: FailedRequest;
}
export const firstLine: (text: string) => string;
export function requestLabel(path: string): string;
```

`firstLine` and `requestLabel` say what a report keeps of a text and of a request's path. The page applies both before it sends or stores a
report, and the server applies them again, so no client can skip them.

`src/types.ts` does not change.

## Per-file behaviour

### Server

- **`src/server-ui-errors.ts`** (new): `registerUiErrorRoutes(app, { log, platform, userHome })`, with `log: Pick<Logger, 'record'>`.
  - `POST /ui-errors` takes one `UiError` and answers `{ ok: true }`. A malformed body answers 400 `{ error: 'body must be a UI error' }`
    and writes nothing.
  - Valid means: `title` and `description` are strings; `window` is one of the two values; `origin` matches `/^[\w./-]{1,120}$/`; `at`
    is exactly what `new Date(at).toISOString()` gives back (an invalid date is a 400, never a throw); `request`, when present, has a
    string `path` starting with `/`, of printable ASCII only, and an integer `status` from 100 to 599. Unknown fields are ignored.
  - `uiErrorLine(error, platform, userHome)` is pure and exported. It writes the fields in the order of the example: `MESSAGE_MAX` cuts the
    end of a line, so the origin comes before the text. `request=` and `status=` are left out when there is no request. The text is
    `title`, or `title: description`, or `(no text)` when both are empty, and only the first line of each: a failed setup's or teardown's
    output follows its first line, and `src/log.ts` never logs it (#299, #654).
  - Only the text goes through `maskPaths(maskTokens(text))`. `maskPaths` would turn the request's path into `<path>`, so that path is
    instead cut to its first two segments without query or fragment, passed through `maskTokens`, and cut to 120 characters.
  - The line is written with `log.record('error', line)`: it passes every `logLevel` and does not echo to stderr. The logger already
    removes line breaks and control characters, so a message cannot forge a second entry.
- **`src/server.ts`**: registers it beside `registerReportRoutes`, outside `requireLive`, so setup mode logs too. The secret and
  `x-hive-ui` gates apply as they stand.
- **`src/server-facts.ts`**: `NOT_ACTIONS` gains the route, so an error shown is no `ui.action`.
- **`src/benchmark/run-mode.ts`**: `isViewerWrite` excludes the route, as it does `/report`.

### Page

- **`src/ui/lib/failed-requests.ts`** (new): `noteFailure(message, request)` keeps the last 20 failures in memory;
  `failureOf(text)` answers the newest one whose message equals `text` and is at most 10 seconds old, else `undefined`.
- **`src/ui/lib/api.ts`**: `parseJson` calls `noteFailure` with the message it is about to throw, `res.url`'s pathname and `res.status`. An
  empty or unparsable `res.url` notes nothing. `gated` lets `UI_ERRORS_PATH` through at once.
- **`src/ui/lib/ui-error-log.ts`** (new): the reporter.
  - `reportUiError(error)` first cuts the request's path with `requestLabel`, passes the first line of `title` and `description` through
    `maskTokens` (`src/report-mask.ts`, which imports only types), then
    cuts each to 1000 characters: a browser refuses a `keepalive` body over about 64 KiB, and the log line holds 1000 anyway. The mask comes
    before the cut, so no half token gets past it. It then posts with `keepalive: true`. It never throws, never rejects and never raises a
    toast.
  - A 403 (the page's secret is an old daemon's) or a rejection with no `status` queues the entry. Any other HTTP refusal drops it: sent
    again, it would be refused again.
  - The queue is one `localStorage` key per entry, `hive.ui-error.<at>.<random>`, so two windows never overwrite each other's, and the keys
    sort by time. Past 200 the oldest keys are removed. An unreadable entry is removed unsent, and a write that fails loses the entry in
    silence.
  - `flushUiErrors()` sends the entries in key order, one at a time, by the same rules. It takes each out before sending it, so two windows
    do not send it twice, and puts it back under the same key when it must stay queued, then stops there. A call while one runs does
    nothing. A successful `reportUiError` also calls it.
  - Storage belongs to the page's origin: when the daemon comes back on another port, the entries wait for a page on the old one. A comment
    says so. `resetUiErrors()` is for tests only.
- **`src/ui/lib/copy-error-button.ts`** (new): the copy button, built with `createElement`, because `toast.ts` is also compiled by the root
  `tsc`, which takes no `.tsx`. A native `<button type="button">` with lucide's `Copy`; after a press it shows `Check` or `X` for 2 seconds,
  and its `aria-label` and `title` follow (`detail.copy`, `detail.copied`, `toast.copyFailed`). It has a visible focus ring and imports
  nothing that imports `toast.ts`.
- **`src/ui/lib/toast.ts`**: exports `toastFrom(origin)`, and `toast = toastFrom('unknown')`.
  - `error` passes sonner `{ duration: ERROR_TOAST_MS, closeButton: true, ...data }`, plus `action` as today, plus the copy button unless the
    call set `cancel` or the toast has no text at all. `ERROR_TOAST_MS = 15_000`.
  - It then calls `reportUiError` with the texts, the window (`detached` when the page's URL has a `window` parameter, else `main`), the
    origin, the time, and `failureOf(title) ?? failureOf(description)`.
  - Every other method stays sonner's own.
- **`src/ui/app-setup.tsx`**: the lost-connection toast gets the id `disconnected`, and its effect's cleanup dismisses it. When `connected`
  is true the effect calls `flushUiErrors()`. `connected` starts true, so a page that just loaded sends what it, or another window, left.
- **`src/ui/components/ReportDialog.tsx`**: the clipboard refusal adds `cancel: null` to its `action: null`.
- **`src/ui/i18n.ts`**: `toast.copyFailed`, "could not copy" / "não foi possível copiar".

### Build

- **`scripts/toast-origin.mjs`** and its `.d.mts` (new): `toastOrigin()`, a vite plugin with `enforce: 'pre'`, over an exported pure
  `stampToast(code, id)`.
  - In a module under `src/ui`, other than `lib/toast.ts`, the line `import { toast } from '<path>/toast';` (with or without `.js`)
    becomes, on that same line, an import of `toastFrom` and `const toast = toastFrom('<module path without extension>');`.
  - A module that imports from that file in any other form throws, naming the module, so the build cannot lose an origin silently. All 73
    imports today use the one form.
  - Module ids are compared with `/` separators and without a `?query`, so it holds on Windows.
- **`vite.config.ts`**: adds the plugin. `vitest.config.ts` does not: tests and their mocks of `@/lib/toast` see the source as written.

## Error handling

A failure to log an error is silent for the user, by design. The original toast is always shown first and does not depend on the report. A
broken disk is already `createAppender`'s case: the file is disabled with one stderr line.

## Design references

None. The interface change is the copy and close buttons on the existing toast, with the theme's own colours.

## Tests

Server (`node:test`):

- A valid error writes one `error` record with the fields in order and answers `{ ok: true }`; with no request, neither `request=` nor
  `status=` appears.
- A token (built at run time), a link and a home path in the text come out masked, for `linux` and `win32`; the request's query and third
  segment never appear.
- Each malformed field answers 400 and writes nothing, an invalid date included.
- Only the first line of a title and of a description is logged. A text with a line separator gives one line in the file; a very long text is cut and the origin survives.
- The route writes no `ui.action`; a frozen run answers it 200, and an open run records no intervention.
- `POST /ui-errors` answers in setup mode, and 403 without `x-hive-ui`.
- `stampToast` rewrites both import forms, leaves other modules and `lib/toast.ts` alone, handles a Windows id, and throws on another form.
- Every module under `src/ui` that imports `lib/toast` is accepted by `stampToast` and gets its own path.

Page (vitest):

- An error toast gets 15 s, a close button and the copy button; a call's own `duration`, `closeButton`, `cancel` and `action` win; a success
  toast's arguments are untouched.
- `toast.error` reports its title, description, window and origin; a title that is a node reports `''`.
- A toast whose text is a request's that just failed carries that path and status; another text, or one over 10 seconds old, does not.
- The copy button copies the title and description, does not dismiss the toast, and on refusal says so with no new toast.
- An unreachable server, or a 403, queues the report, and a flush sends it once, in order; a 400 is dropped; the 201st entry drops the
  oldest; no failure raises a toast.
- Entries left in `localStorage`, one by a main window and one by a detached one, are both sent when a page loads, each with its own
  `window`; an unreadable one is removed.
- A token in a queued text is masked in `localStorage`, one that crosses the 1000-character cut included.
- Neither the request sent nor the queue holds a text's lines below the first, or a path's third segment.
- The lost-connection toast is dismissed on reconnection, and the queue is flushed then.

Existing tests change only where they assert the arguments sonner receives, the lost-connection toast or the report dialog's clipboard
refusal. Those that let the real `toast.ts` run with a counting `fetch` mock the reporter.

## Done

1. `pnpm test:affected` is green, and `pnpm build` succeeds.
2. With the app running, cause a refused action. Its toast stays about 15 seconds, stays while hovered, and closes with its button; a success
   toast still leaves after about 4 seconds.
3. The copy button puts the message in the clipboard and the toast stays open.
4. `tail hive.log` in the Hive's home shows a `ui.error` line for that toast, with its text, module, request and status.
5. With the main window and a detached one open, stop only the daemon and run `hive` again, so it comes back on the same port. The main window
   reloads by itself, and hive.log then has both lost-connection lines, `window=main` and `window=detached`, with `shown=` at the time the
   connection was lost.
6. The server tests for masking pass: a token-shaped string, a link and a home path in an error's text are written as `<token>`, `<url>` and
   `<path>`.

## Out of scope

- A list or panel of recent errors in the app.
- Errors shown inline (forms, banners, the start failure page) rather than as toasts.
- The words of failed routes the UI does not show, and any change to `http.error`, `facts.jsonl` or telemetry.
- Success, info and custom toasts, and the `Infinity` durations already set.
- Moving undelivered reports to a daemon that comes back on another port.
- Reloading a detached window after a daemon restart: it stays disconnected there, as today.
