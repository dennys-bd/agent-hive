# Error toasts stay long enough to be read, and every one is logged — walkthrough

- **Task:** OWJVKK6C-2 (no issue number)
- **Spec:** `design/specs/2026-12-30-error-toasts-readable-logged-design.md`
- **Plan:** `design/plans/2026-12-30-error-toasts-readable-logged.md`
- **Branch:** `hive/OWJVKK6C-2-error-toasts-stay-long-enough`

## What was built

An error toast now stays 15 seconds instead of 4, with a close button and a copy button. A success toast is unchanged. Each error toast
also writes one masked line in `hive.log`, with its text, the module that raised it and, when a request caused it, that request:

```
2026-12-30T14:32:08.120Z ERROR ui.error window=main from=components/run-refusal-toast request=/tasks/local%3A2 status=409 shown=2026-12-30T14:32:08.101Z: the task is already running
```

A report the server cannot take (it is down, or it restarted and refuses the page's old secret) waits in `localStorage` and is sent when a
page loads or reconnects. The lost-connection toast now leaves when the connection is back.

### Files, in reading order

1. `src/ui-errors.ts`: the shape of a report, and the two functions that say what it keeps of a text and of a request's path. Page and
   server share it.
2. `src/server-ui-errors.ts`: `POST /ui-errors`, which checks the report, masks it and writes the line. `src/server.ts` registers it.
3. `src/server-facts.ts`, `src/benchmark/run-mode.ts`: the route is neither a user action nor an intervention in a benchmark run.
4. `src/ui/lib/toast.ts`: the wrapper every module already used. The duration, the buttons and the report are added here, once.
5. `src/ui/lib/copy-error-button.ts`: the copy button. A refused copy shows on the button, never as another toast.
6. `src/ui/lib/failed-requests.ts`, `src/ui/lib/api.ts`: remember the last failed requests, so a toast showing a request's message can name it.
7. `src/ui/lib/ui-error-log.ts`: sends the reports and keeps the queue.
8. `src/ui/app-setup.tsx`: dismisses the lost-connection toast and sends the queue.
9. `src/ui/components/ReportDialog.tsx`, `src/ui/i18n.ts`: no copy button where the clipboard just refused, and the one new string.
10. `scripts/toast-origin.mjs`, `vite.config.ts`: the build step that writes each module's path into its `toast` import.

### Deviations from the plan

The security review led to three changes. The spec and the plan now describe them.

- Only the first line of a title and of a description is logged. A failed setup or teardown puts its command's output on the lines below,
  which `src/log.ts` never logs because it can hold a secret. The toast and its copy button keep the whole text.
- The page cuts a request's path to two segments before it sends or stores a report. The server still does it too.
- The route refuses a path with anything but printable ASCII, so a control character cannot pass for another field.

### Assumptions

- "Its text" in the task means the text without a command's output, for the reason above.
- hive.log is the file meant by "`hive.log` or `events.jsonl`"; `facts.jsonl` never holds a text or a path.
- Recent errors get no list in the app: hive.log answers for a toast that vanished.
- Every other choice is in the spec's `## Closed decisions`, marked `assumed`.

### Risks

- A module that imports `toast` in any form but `import { toast } from '…/toast';` fails the build, on purpose: its errors would lose their
  origin. The message names the module.
- Names in a message (a task's title, a workspace, a file) are logged as they are. hive.log is readable by its user only.
- A daemon that comes back on another port does not receive the reports queued for the old one.

## Open findings

None. The code review had no findings. The security review's one HIGH and two LOW findings are fixed and confirmed.

## Done criteria not met

- **1, in part:** `pnpm build` succeeds with the final code, but no complete run of `pnpm test:affected` with it exited 0. See `## Tests`.
- **2 to 5** need the running app and were not run. They are the manual checks below.

Criterion 6 is met: `test/server-ui-errors.test.ts` covers the masking of a token, a link and a home path, on Linux and Windows paths.

## Tests

`pnpm test:affected`, with every code change in place:

| Part | Result |
|---|---|
| Lint and types | pass |
| Node | 8549 tests: 8491 pass, 3 fail, 55 skipped |
| Vitest | 4538 tests: 4537 pass, 1 fails |

The machine was overloaded by other work during the run (load average above 25). The four failures were waits that ran out:

- `shell-init.test` (2) and `editor-install.test` (1) pass when their files run alone.
- `App.test`, "a refused terminal's toast opens Settings on workspaces", passes and fails from one run to the next. It gives a button one
  second to appear with the whole app rendered. It fails at the same line under load with the base branch's `src/ui/lib/toast.ts` in place,
  so the new toast did not cause it. The test was left as it is.

Earlier complete runs failed in other files, and those passed alone as well, except `wsl-machine-node.test` (1), which failed again when its
file was rerun under load and passed in the last complete run. A run on an idle machine, or in CI, is still needed to see the whole suite
green at once.

## Manual checks

No visual reference exists for this change, so there was no UI comparison.

1. Run `pnpm start` and cause a refused action, such as starting a task that already runs. The toast stays about 15 seconds, stays while the
   pointer is over it, and closes with its button. A success toast still leaves after about 4 seconds.
2. Look at that toast in the light and dark themes: the copy, close and report buttons fit and do not cover the text. Reach the copy button
   with Tab: its focus ring is visible.
3. Press the copy button. The icon turns into a check for 2 seconds, the toast stays, and the clipboard holds the message.
4. Run `tail hive.log` in the Hive's home. The last `ui.error` line has the toast's text, a `from=` that names a module and not `unknown`,
   and the request with its status.
5. Open a task in a detached window, stop only the daemon and start it again on the same port. The main window reloads, and hive.log has a
   lost-connection line for `window=main` and one for `window=detached`, each with a `shown=` at the time the connection was lost.
6. Make a workspace's setup fail with a `RUN` line that prints a word and exits with 1. The toast shows the word below its first line, and
   the text of the `ui.error` line ends before the command's output.
