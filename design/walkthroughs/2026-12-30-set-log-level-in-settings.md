# Set the log level in Settings — walkthrough

- **Task:** OWJVKK6C-1 (created in the Hive; no issue number)
- **Spec:** `design/specs/2026-12-30-set-log-level-in-settings-design.md`
- **Plan:** `design/plans/2026-12-30-set-log-level-in-settings.md`
- **Branch:** `hive/OWJVKK6C-1-set-the-log-level-in-settings`

## What was built

Settings › app has a **log** card with one radio row per level (`warn`, `info`, `debug`), each saying what it writes to `hive.log`, in
English and Portuguese. The choice is saved with the form, written to `hive.config.json` and applied to the running loggers by the same
save, with no restart. Nobody has to edit the file by hand any more.

Files, in the order to read them:

1. `src/types.ts`: `LOG_LEVELS` and `LogLevel` now live here, and `SettingsBody` gains `logLevel?`. They moved from `src/log.ts`, which
   imports `node:fs` and so cannot be loaded by the browser bundle.
2. `src/log.ts`, `src/facts.ts`, `src/config.ts`: only where the two names come from changes.
3. `src/settings-save.ts`: the one server line that changes behaviour. The body's level wins, and a body without it keeps the saved one.
4. `src/server.ts`: a comment. `activate` already applied the level on every save.
5. `src/ui/lib/settings-form.ts`, `src/ui/lib/settings-sections.ts`: the draft carries the level, always sends it, and belongs to the app
   section, which gives it the unsaved mark and the save bar.
6. `src/ui/components/settings/LogGroup.tsx` (new): the card and its Settings search entries.
7. `src/ui/components/settings/AppSection.tsx`: the card sits after the tours card and before the telemetry card, and so do its entries.
8. `src/ui/i18n.ts`: five keys in each language.
9. Tests: `test/settings-save.test.ts`, `test/server.test.ts`, `test/settings-form.test.ts`, `test/log.test.ts`,
   `test/ui/LogGroup.test.tsx` (new), `test/ui/AppSection.test.tsx`, `test/ui/Settings.test.tsx`, `test/ui/Settings.search.test.tsx`.

**Deviations from the plan:** none in the code. The code review led to one extra change: in `test/server.test.ts`, the existing test for a
save without `logLevel` called that body the form's, which is no longer true, so the variable and its comment were reworded.

**Risks**

- The form always sends the level it loaded, so a hand edit of the file made while Settings is open is overwritten by the next save, as for
  every other field.
- `facts.jsonl` follows the same level. At `warn` it drops its `info` records, so the memory card's numbers go blank as its window ages
  out. A hand-edited file already did this; it is now easier to reach.

**Assumptions:** nobody was available to answer questions, so the open points were settled from the task and the code. They are the rows
marked `assumed` in the spec's `## Closed decisions`. One more was made during the build: the debug line keeps the task's wording despite
the first finding below, because the task gives that wording and the spec leaves what each level writes out of scope.

## Open findings

- **MEDIUM, the debug line promises more than the log keeps.** The card says debug never writes "a response or a token".
  `loggedGql` (`src/sources/github-gql.ts:126-140`) writes the first 200 characters of each GitHub call's variables and query, which can
  hold the start of an issue's or a document's text, and, on a failure, the first line of the error, which can be GitHub's own message.
  The Hive's own credential is not in it, but a token pasted at the start of such a text would be. The logging predates this change; the
  promise in the interface is new. `hive.log` is local and readable only by its user, so the risk is someone sharing a debug log because
  they trusted the line. To close it, log the operation and the variables' names instead of their values and an error class instead of
  its message, or soften the line in both languages.
- **LOW, an agent's bad answer is logged at `warn`.** `src/server-assist.ts:134` and `src/server-template-review.ts:96` write the start of
  an answer that could not be parsed, at every level. Predates this change; the same wording is affected.
- **LOW, debug lines hold absolute paths.** `src/tree-watch-root.ts:99`, `:168` and `:179` write a worktree's full path. Predates this
  change.
- **LOW, a switch to `warn` leaves no line naming it.** The level changes before the `config … logLevel=` line, which is `info` and is
  then dropped (`src/server.ts:1193-1195`). The order predates this change.

## Done criteria not met

- `pnpm test:affected` is green: **not met in a single run** on the finished branch. See `## Tests`.

The others are met as far as tests can show. The card, its copy in both languages, the loaded level, the saved level and the search are
covered by the interface tests; the switch without a restart, the file's content and the refusal of a bad value by
`test/server.test.ts`. That `DEBUG` lines appear and stop in a real `hive.log` is left to manual checks 2 and 3.

## Tests

Command: `pnpm test:affected`. It exits 1 on the finished code: tests that start real shells and processes time out. The machine was
heavily loaded during the runs (load average up to about 35).

| Run | Result |
|---|---|
| Lint and types | Pass |
| vitest | 4268 passed, 0 failed |
| node, in the full command | 7571 passed, 3 failed, 48 skipped: `shell-init` (2), `worktree-steps` (1) |
| node, again after the review fix (`pnpm run affected:node`) | 7572 passed, 2 failed, 48 skipped: `shell-init` (the same 2) |
| `shell-init` and `worktree-steps` only | `shell-init` failed the same 2; `worktree-steps` passed |
| `shell-init` alone, same build | All 18 passed |

- So every test passed at least once on the finished source, but never all in one run. The two of `shell-init` stop at their own 20 s
  limit each time they fail.
- The change edits none of the modules those tests are about (`src/shell-init.ts`, `src/spawn.ts`, `src/worktree-steps.ts`).
- Earlier runs during the build failed on other tests of the same kind (`wsl-machine-node`, `server-machines`, `command-shim`,
  `wsl-distro-tools`, `wsl-exe`), which passed in both node runs above.
- These failures were not compared with the base commit, so it is not shown that they happen without this change. A run on an idle machine
  or in CI should settle it.

## Manual checks

No design reference exists for this card, so no visual comparison was made, and the app was not opened.

1. Open Settings › app. The log card is full width, after the tours card and before the telemetry card, with three rows. Read it in English
   and in Portuguese, in the light and the dark theme.
2. Choose `debug` and save, without restarting. Change the signal: `hive.log` gains a `DEBUG setSignal …` line, and `hive.config.json` holds
   `"logLevel": "debug"`.
3. Choose `info` and save. Change the signal again: no new `DEBUG` line appears.
4. Close and reopen Settings: the saved level is selected.
5. Search Settings for "log level", "debug" and, in Portuguese, "nível do log": each leads to the field.
