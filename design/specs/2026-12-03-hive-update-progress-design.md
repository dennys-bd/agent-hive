# hive_update: a worker reports its progress while it works — design

Task: F5F62API-3 (from an ideation session).
Extends: the workers' MCP server (#99, `src/mcp.ts`, `src/mcp-optional.ts`), the optional tools and their switches (#333, `OPTIONAL_TOOLS`,
`src/server-mcp.ts`, `McpToolRow`), the protocol text (#336, `src/protocol.ts`), the task card's footer line (#542, `taskStatus` in
`src/ui/components/FlowTask.tsx`). `docs/agent/hive/specs/2026-09-15-agent-hive-design.md` stays authoritative for anything not overridden
here. None of those specs is present in this repository's `design/specs/`; this spec describes only the delta against the code as it is.

## Problem

While a stage runs, the card says only `working`: the user cannot tell whether a build is on its first plan task or its last without
opening the session. The worker knows ("6/11 plan tasks done") but has no way to tell the Hive short of `hive_ask` or `hive_done`, both of
which mean something else. The task asks for a tool the worker calls during a stage to keep its task's progress up to date, shown in the
interface.

## Approach

A new MCP tool `hive_update { text, done?, total? }`. The server validates it and dispatches a new event `{ type: 'update', ptyId,
progress }`; the reducer stores the progress on the calling `Worker` (a new optional field), replacing the previous one. The card's footer
line, while the task reads `working`, shows it instead of the bare status word. The progress lives and dies with the run: no persistence,
no timeline entry. The tool is optional (switchable in Settings, like `hive_task`), the protocol tells every stage run to call it, and
`/hive:new-build` tells its worker to call it after each plan task.

## Closed decisions (assumptions: nobody was available to answer, each was settled from the task and the code)

| # | Decision | Reason |
|---|---|---|
| 1 | Input: `text` (required, trimmed, 1 to 120 characters, one line: a line break is refused) plus an optional pair `done` / `total`, integers with `total ≥ 1` and `0 ≤ done ≤ total`; one of the pair without the other is refused. | The task's own open point: stages without a plan only have a sentence, so the sentence is the constant and the fraction is extra. 120 fits the card's single line with room for the fraction; a footer line never wraps. |
| 2 | Each call replaces the worker's progress whole; there is no history. | It says "what is happening now". A history is what the activity timeline is for, and a per-call record there would flood it (decision 6). |
| 3 | Stored on `Worker` as `progress?: WorkerProgress` (`{ text: string; done?: number; total?: number; at: string }`), a new type in `src/types.ts`. | The worker is the run; a new run (a restart, the next stage, a continuation in a new pty) starts without one, so a stale "10/11" never shows on the next stage. `at` lets the UI say how old it is in the tooltip. |
| 4 | Cleared when the run continues in place into another stage (the same patch that clears `done` and `verdict`), and never otherwise: a question, a turn's end or a backoff keeps it. | A continuation is a new stage whose fraction means nothing for the old one. A question only pauses the work; the progress is still true when it resumes. |
| 5 | Shown in the card's footer line (and so the list row, which shares `taskStatus`) only when the task reads `working` and one of its live workers has a progress: `6/11 · text` with the pair, `text` without, in the working tone, truncated, the full text and its age in the `title`. With several live workers, the one with the newest `at`. Any other state (waiting, backoff, approval, error, setup) keeps its current line: those outrank progress. | `working` is the only state whose line says nothing beyond its word; a question or an error is what the user must act on. The text is the worker's own, so it is shown as is, not translated. |
| 6 | No timeline entry and no fact of its own; `recorded()` already writes the call's fact as for every tool, with no text in it. | The activity timeline (#616) lists events with durations (stages, questions, approvals); a stream of progress lines is not one. The text could carry repository details, which facts never hold. |
| 7 | The Monitor View (#630) is not built yet (`rail.monitor` is "soon"); it reads `Worker.progress` from the state when it lands. Nothing is done for it here. | The task names it as a natural place, not a requirement; the field in the state is all it needs. |
| 8 | An optional tool: `hive_update` joins `OPTIONAL_TOOLS`, so Settings can turn it off; turning it off drops its protocol passage (`EFFECT` `passage`). | Unlike `hive_done` nothing breaks without it, so it does not belong in `LOCKED_TOOLS`. |
| 9 | Registered only for a worker that holds a task (`mountMcp`'s `isLocal` check, as for `hive_done`); a local session gets neither the tool nor the passage. An unknown worker is refused with `unknown_worker`, as every tool. | A local session has no card to show progress on. |
| 10 | No rate limit. | Each call is one reducer patch on a field and one state broadcast, the same as a hook's; a worker calls it a few times per stage. |
| 11 | The protocol gets a new block `update`, stage text only: "While a stage runs, call `hive_update` with one short line on what you are doing whenever you start a new step; when the work has countable parts (plan tasks, files, checks), pass `done` and `total` too." Gated on the tool (`tool: 'hive_update'`). A free session (the user drives it) gets no text; the tool stays registered for it. | The task's open point "the stage skills must ask workers to call it": the protocol reaches every stage of every workflow, including the user's own skills, not only the Hive's plugin. A user driving a session sees the session already. |
| 12 | `/hive:new-build`'s skill adds one line in its task loop: after each plan task goes green, call `hive_update` with `done` = tasks green, `total` = the plan's tasks and the task's title as `text`; then once for each later step (review, security review, PR) with a sentence only. `/hive:new-plan` and `/hive:new-spec` get nothing beyond the protocol. | Build is the long stage with a real fraction; plan and spec are short and have no countable parts, so the protocol's general line covers them. The skill names the tool unconditionally, as it already does `hive_task`. |
| 13 | Answer `ok`. Refusal codes: `unknown_worker`, `bad_progress` (with a message naming the rule broken). | The kit's existing `refuse` / `reply` shape. |

## Types (`src/types.ts`)

- `WorkerProgress { text: string; done?: number; total?: number; at: string }` (`at` ISO, stamped by the server at the call).
- `Worker.progress?: WorkerProgress`, commented as the run's latest progress line, cleared on an in-place continuation.
- `Event` gains `{ type: 'update'; ptyId: string; progress: WorkerProgress }`.
- `OPTIONAL_TOOLS` gains `'hive_update'`; the protocol's block ids gain `'update'`.
- `PROGRESS_TEXT_MAX = 120`, exported for the server and the tests.

## Behaviour per file

- `src/mcp-optional.ts`: `registerUpdateTool` — `livePtyId` else `unknown_worker`; a held task else `unknown_worker` (decision 9 keeps it
  off a local session at registration, this covers a race); `progressProblem({ text, done, total })` (pure, exported, decision 1) else
  `bad_progress`; `dispatch({ type: 'update', ptyId, progress: { …, at: new Date().toISOString() } })`; `reply(OK)`. Added to `REGISTER`.
  `registerOptionalTools` takes the `isLocal` flag from `mountMcp` and skips it for a local worker.
- `src/orchestrator.ts`: `case 'update'`: `liveWorker(state, ptyId) ? patch(state, ptyId, { progress }) : none(state)`; no fill. The
  in-place continuation's patch adds `progress: undefined`. The reducer stays pure.
- `src/protocol.ts`: `UPDATE_LINE` and the `update` block (decision 11), stage text only, `tool: 'hive_update'`.
- `src/ui/lib/` (new pure helper `progressLine(task, state)`) and `src/ui/components/FlowTask.tsx`: in `taskStatus`, where `current` is
  `working` and not `byAction`, the helper picks the newest progress of the task's live workers and formats it (decision 5); the footer's
  `title` gets the full line and `t('task.progressAge', { time })`.
- `src/ui/components/plugins/McpToolRow.tsx`: `DESCRIPTION.hive_update`, `EFFECT.hive_update: 'plugins.mcp.effect.passage'`.
- `src/ui/i18n.ts`: `plugins.mcp.tool.hive_update` — "reports what the session is doing" / "conta o que a sessão está fazendo";
  `task.progressAge` — "updated {time} ago" / "atualizado há {time}".
- `assets/plugin/skills/new-build/SKILL.md.liquid`: decision 12's line in the task loop.

## Tests

- MCP tests: `progressProblem` accepts text only and a valid pair; refuses empty, over 120, a line break, `done` without `total`,
  `done > total`, `total` 0, a non-integer. The tool answers `ok` and dispatches the event with `at`; an unknown worker gets
  `unknown_worker`; a local worker's `tools/list` lacks it; `mcp.off` with `hive_update` drops it.
- `test/orchestrator` tests: `update` sets `progress` on the live worker and leaves the rest of the state equal; a second call replaces
  it; an unknown or ended pty changes nothing; an in-place continuation clears it; a `waiting` transition keeps it.
- Protocol tests: the stage text has the update line; the session and local texts do not; `mcp.off` with `hive_update` drops it.
- vitest, `progressLine` / `taskStatus`: working with a progress shows `6/11 · text`; text only shows the text; waiting with a progress
  shows the waiting line; two workers pick the newest; no progress keeps `working`.
- The Settings tool list includes `hive_update` as switchable.

## Out of scope

- The Monitor View (#630) and any timeline entry (decisions 6, 7).
- Progress in the task's detail panel, the menu bar or notifications.
- Persisting the progress across a restart of the Hive.

## Done

- A stage worker calling `hive_update` with `text: "Task 6: the reducer rule", done: 6, total: 11` makes its card read
  `6/11 · Task 6: the reducer rule` in the working tone within one state broadcast, and its next call replaces it.
- A question from that worker shows the question, not the progress; once answered and working again, the progress shows again.
- The next stage's run starts with no progress on the card.
- Settings lists `hive_update` with a switch; off, the tool is absent from `tools/list` and the protocol has no update line.
- `/hive:new-build` calls it after each green plan task.
- `pnpm test:affected` is green.
