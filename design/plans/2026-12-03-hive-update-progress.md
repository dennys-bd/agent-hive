# Implementation Plan: hive_update, a worker's progress shown on its task card

**Goal:** Give a stage worker an MCP tool, `hive_update { text, done?, total? }`, that it calls while it works. The latest line is stored on its `Worker` and shown in the card's footer while the task reads `working`. The line is cleared when the run continues in place into the next stage. Settings can switch the tool off, the stage protocol tells every run to call it, and `/hive:new-build` calls it after each green plan task.

**Architecture:**
- The tool's handler, in `src/mcp-optional.ts`, validates the input with a pure `progressProblem` and dispatches `{ type: 'update', ptyId, progress }`.
- The pure reducer patches `Worker.progress` with the existing `patch`. `continueInPlace` clears it.
- The protocol gets a stage-only `update` block gated on the tool.
- The UI reads `Worker.progress` from the broadcast state through a pure helper `progressLine`, which `taskStatus` calls.

**Tech Stack:** Node 24, TypeScript strict, ESM, pnpm, Express, `@modelcontextprotocol/sdk`, zod, React and vitest for the UI, `node:test` with `node:assert/strict` for the rest.

**Spec:** `design/specs/2026-12-03-hive-update-progress-design.md`

---

## Global Constraints

- Node 24, pnpm, TypeScript strict, no `any`. ESM: every relative import ends in `.js`.
- `execFile` takes argv arrays and never a shell string. This plan adds no exec.
- The reducer in `src/orchestrator.ts` stays pure and immutable: it returns new state and never mutates.
- No new runtime dependency.
- No token, absolute home path, account name or GitHub Project number in `src/`, `test/`, `assets/` or a log line. The worker's progress text is never logged and never written to a fact.
- New files stay under 400 lines and new functions under 50 lines. Code comments are in English and say why, not what.
- Every new UI string goes in both languages in `src/ui/i18n.ts` and is agent-neutral. Colour is used only for status: the progress line uses the `working` tone.
- Use the glossary's names: "task", never "card", in copy and types.
- `pnpm test:affected` is green before each commit. Each task below is one commit and leaves the suite green.
- Conventional commits (`<type>: <description>`), with no `Co-Authored-By` and no `Claude-Session` trailer.
- How to run one test while doing TDD:
  - node: `pnpm exec tsc && node --test dist/test/<file>.test.js`
  - vitest: `pnpm exec vitest run <path>`
  - A RED step that is a `tsc` error, because a symbol does not exist yet, counts as the failing run.

## File map

| File | Change | Why |
|---|---|---|
| `src/types.ts` | modify | Adds `WorkerProgress`, `PROGRESS_TEXT_MAX`, `Worker.progress`, the `update` event and `'hive_update'` in `OPTIONAL_TOOLS` |
| `src/orchestrator.ts` | modify | Adds `case 'update'` |
| `src/reducer-kit.ts` | modify | `continueInPlace`'s `kept` worker gets `progress: undefined` |
| `src/log.ts` | modify | `describeEvent` gets `case 'update'` (its switch is exhaustive) and never logs the text |
| `src/facts.ts` | modify | `RefusalCode` gains `'bad_progress'` |
| `src/mcp-optional.ts` | modify | Adds `progressProblem`, the messages, `UPDATE_DESCRIPTION` and `registerUpdateTool`; `REGISTER` entry; `registerOptionalTools(…, isLocal)` |
| `src/mcp.ts` | modify | Passes `isLocal` to `registerOptionalTools` |
| `src/ui/components/plugins/McpToolRow.tsx` | modify | `DESCRIPTION.hive_update`, `EFFECT.hive_update` (tsc requires both once the tool is in `OPTIONAL_TOOLS`) |
| `src/ui/i18n.ts` | modify | `plugins.mcp.tool.hive_update` and `task.progressAge`, in en and pt |
| `src/protocol.ts` | modify | Adds `UPDATE_LINE` and the `update` block; `ProtocolBlock.session` becomes optional |
| `src/server-protocol.ts` | modify | `ProtocolView.blocks[].session` becomes optional |
| `src/ui/lib/progress-line.ts` | create | Pure `progressLine(workers, now)` |
| `src/ui/components/FlowTask.tsx` | modify | `TaskStatus.title`; `taskStatus` uses `progressLine`; `FooterStatus` shows the title |
| `assets/plugin/skills/new-build/SKILL.md.liquid` | modify | Decision 12's line in Stage 1 |
| `test/orchestrator.test.ts` | modify | Reducer tests and the log line |
| `test/mcp-update.test.ts` | create | `progressProblem` and the tool end to end through `mountMcp` |
| `test/mcp.test.ts` | modify | The tools/list enumerations at lines 83 and 594 gain `hive_update` |
| `test/server-mcp.test.ts` | modify | The tools enumeration at line 62 gains `hive_update` |
| `test/ui/McpScreen.test.tsx` | modify | The switch labels at line 32 gain `hive_update` |
| `test/protocol.test.ts` | modify | `TODAY_STAGE`, the tool/local enumerations, a new block test |
| `test/server-protocol.test.ts` | modify | `TOOL_OF` gains `update` |
| `test/ui/ProtocolScreen.test.tsx` | modify | The block id list at line 36 gains `'update'` |
| `test/ui/progress-line.test.ts` | create | `progressLine` unit tests |
| `test/ui/FlowTask.test.tsx` | modify | The card renders the progress and a question outranks it |
| `test/plugin.test.ts` | modify | The new-build test checks the `hive_update` line |

`test/mcp-local.test.ts:47` needs no change. It already asserts the exact tool list of a local session, so it guards decision 9.

---

## Task 1: Type, reducer rule, continuation clear and log line

**Files:** `src/types.ts`, `src/orchestrator.ts`, `src/reducer-kit.ts`, `src/log.ts`, `test/orchestrator.test.ts`

**Interfaces (`src/types.ts`):**
- Next to `WorkerBackoff`, around line 55:
  ```ts
  /** The longest progress line hive_update takes (F5F62API-3): the task's footer is one line, with room for the fraction. */
  export const PROGRESS_TEXT_MAX = 120;
  /** A run's latest progress (F5F62API-3): the worker's own line, an optional done/total pair, and when the server took it (ISO). */
  export interface WorkerProgress { text: string; done?: number; total?: number; at: string }
  ```
- In `Worker`, after `semaphoreNotice`:
  ```ts
  progress?: WorkerProgress; // F5F62API-3: the run's latest hive_update, replaced whole by the next; cleared on an in-place continuation, never persisted
  ```
- In the `HiveEvent` union, after `'ask'`:
  ```ts
  | { type: 'update'; ptyId: string; progress: WorkerProgress } // hive_update: what the run is doing now (F5F62API-3)
  ```

**Implementation:**
- `src/orchestrator.ts`, after `case 'ask'`:
  ```ts
  case 'update': return liveWorker(state, event.ptyId) ? patch(state, event.ptyId, { progress: event.progress }) : none(state); // F5F62API-3: no fill, a line frees nothing
  ```
- `src/reducer-kit.ts`, in `continueInPlace`'s `kept`:
  ```ts
  status: 'working', done: undefined, verdict: undefined, question: undefined, progress: undefined, lastEvent: { kind: 'continuing' },
  ```
- `src/log.ts`, after `case 'ask'`:
  ```ts
  case 'update': return `update pty=${shortId(event.ptyId)}`; // the line is the worker's text: never logged
  ```

`state-store.ts`'s `normalizeWorker` picks fields by name, so `progress` is dropped on load without a change (the spec keeps the progress out of persistence).

**Steps:**
- [ ] Add these tests to `test/orchestrator.test.ts`, after `'done, pr and ask ignore an unknown worker (#99)'`. They reuse `filled`, `stopped`, `reduce` and `describeEvent`, which the file already has:
  ```ts
  const PROGRESS = { text: 'Task 6: the reducer rule', done: 6, total: 11, at: '2026-12-03T10:00:00.000Z' };

  test('update sets the live worker\'s progress and nothing else, with no effect; a second call replaces it; a question keeps it; an unknown or ended pty changes nothing (F5F62API-3)', () => {
    const first = filled(1, 1).state;
    const id = first.workers[0].runId!;
    const updated = reduce(first, { type: 'update', ptyId: id, progress: PROGRESS });
    assert.deepEqual(updated.effects, []);
    const { progress, ...rest } = updated.state.workers[0];
    assert.deepEqual([progress, rest], [PROGRESS, first.workers[0]]);
    assert.deepEqual({ ...updated.state, workers: first.workers }, first, 'the rest of the state is equal');
    const next = { text: 'Task 7: the route', done: 7, total: 11, at: '2026-12-03T10:05:00.000Z' };
    const replaced = reduce(updated.state, { type: 'update', ptyId: id, progress: next }).state;
    assert.deepEqual(replaced.workers[0].progress, next, 'replaced whole');
    const asked = reduce(replaced, { type: 'ask', ptyId: id, question: 'Which base?' }).state;
    assert.deepEqual([asked.workers[0].status, asked.workers[0].progress], ['waiting', next], 'a question pauses the work: the progress stays');
    assert.equal(reduce(first, { type: 'update', ptyId: 'ghost', progress: PROGRESS }).state, first);
    const ended = reduce(first, { type: 'exit', ptyId: id }).state;
    assert.equal(reduce(ended, { type: 'update', ptyId: id, progress: PROGRESS }).state, ended);
  });

  test('an in-place continuation clears the run\'s progress with done and verdict (F5F62API-3)', () => {
    const first = filled(1, 1).state; // spec → dev continues the session
    const id = first.workers[0].runId!;
    const reported = reduce(first, { type: 'update', ptyId: id, progress: PROGRESS }).state;
    const { state } = stopped(reported, id);
    assert.deepEqual([state.workers[0].runId, state.workers[0].lastEvent, state.workers[0].progress], [id, { kind: 'continuing' }, undefined]);
  });

  test('the update log line names the pty, never the worker\'s text (F5F62API-3)', () => {
    const line = describeEvent({ type: 'update', ptyId: 'p1', progress: PROGRESS });
    assert.ok(line.startsWith('update pty='), line);
    assert.equal(line.includes('reducer rule'), false);
  });
  ```
- [ ] Run `pnpm exec tsc`. It should fail: `'update'` is not a `HiveEvent`.
- [ ] Implement the types, the reducer case, the continuation clear and the log case above.
- [ ] Run `pnpm exec tsc && node --test dist/test/orchestrator.test.js`. It should pass. Then run `pnpm test:affected` and expect green.
- [ ] Commit: `feat: worker progress in the state, set by an update event`

## Task 2: The hive_update tool, its switch and its Settings row

**Files:** `src/types.ts`, `src/facts.ts`, `src/mcp-optional.ts`, `src/mcp.ts`, `src/ui/components/plugins/McpToolRow.tsx`, `src/ui/i18n.ts`, `test/mcp-update.test.ts`, `test/mcp.test.ts`, `test/server-mcp.test.ts`, `test/ui/McpScreen.test.tsx`

The Settings row lands in this task because `DESCRIPTION` and `EFFECT` are `Record<OptionalTool, …>`, so `tsc -p src/ui` fails as soon as the tool joins `OPTIONAL_TOOLS`.

**Interfaces:**
- `src/types.ts`:
  ```ts
  export const OPTIONAL_TOOLS = ['hive_remember', 'hive_recall', 'hive_revise', 'hive_forget', 'hive_create_task', 'hive_task', 'hive_update', 'benchmark_list', 'benchmark_get', 'benchmark_draft'] as const;
  ```
- `src/facts.ts`: `RefusalCode` gains `| 'bad_progress'`, next to `'bad_question'`.
- `src/mcp-optional.ts` (it imports `OK` from `./mcp-kit.js` and `PROGRESS_TEXT_MAX`, `type WorkerProgress` from `./types.js`):
  ```ts
  export const PROGRESS_TEXT_MESSAGE = `text must be one line of 1 to ${PROGRESS_TEXT_MAX} characters.`;
  export const PROGRESS_PAIR_MESSAGE = 'done and total come together, as integers with total at least 1 and done from 0 to total.';
  export const UPDATE_DESCRIPTION = `Tell the Hive what this run is doing now; its task shows it while it works. text: one line of at most ${PROGRESS_TEXT_MAX} characters. `
    + 'When the work has countable parts (plan tasks, files, checks), pass done and total too: integers, total at least 1, done from 0 to total. Each call replaces the previous one.';

  /** Why a hive_update is refused (F5F62API-3, decision 1), or undefined when it holds. Pure: the tool and the tests share it. */
  export function progressProblem({ text, done, total }: Pick<WorkerProgress, 'text' | 'done' | 'total'>): string | undefined {
    const line = text.trim();
    if (line === '' || line.length > PROGRESS_TEXT_MAX || /[\r\n]/.test(text)) return PROGRESS_TEXT_MESSAGE;
    if (done === undefined && total === undefined) return undefined;
    if (done === undefined || total === undefined) return PROGRESS_PAIR_MESSAGE;
    return Number.isInteger(done) && Number.isInteger(total) && total >= 1 && done >= 0 && done <= total ? undefined : PROGRESS_PAIR_MESSAGE;
  }

  // hive_update (F5F62API-3): the run's latest progress for its task's footer. A worker with no task has no task to show it on: refused as
  // unknown, which covers a task gone since registration. The text never reaches a record: recorded() writes the call's outcome only
  function registerUpdateTool(server: McpServer, deps: McpDeps, header: string | undefined): void {
    server.registerTool('hive_update', {
      description: UPDATE_DESCRIPTION,
      inputSchema: { text: z.string(), done: z.number().optional(), total: z.number().optional() }, // integers checked by progressProblem, so a refusal is bad_progress
    }, async ({ text, done, total }) => recorded(deps, header, 'hive_update', async () => {
      const ptyId = livePtyId(deps, header);
      const current = deps.live();
      const worker = ptyId === undefined ? undefined : current?.state.workers.find((s) => s.runId === ptyId);
      if (!ptyId || !current || !worker || !taskOfWorker(current.state, worker)) return refuse('unknown_worker', UNKNOWN_WORKER_MESSAGE);
      const problem = progressProblem({ text, done, total });
      if (problem) return refuse('bad_progress', problem);
      const pair = done === undefined || total === undefined ? {} : { done, total };
      await deps.dispatch({ type: 'update', ptyId, progress: { text: text.trim(), ...pair, at: new Date().toISOString() } });
      return reply(OK);
    }));
  }
  ```
- `REGISTER` gains `hive_update: registerUpdateTool`.
- `registerOptionalTools` gains a parameter:
  ```ts
  /** … A local session (isLocal, #256) never gets hive_update: it has no task to show progress on (F5F62API-3, decision 9). */
  export function registerOptionalTools(server: McpServer, deps: McpDeps, header: string | undefined, off: readonly OptionalTool[], isLocal: boolean): void {
    for (const name of OPTIONAL_TOOLS) if (!off.includes(name) && !(isLocal && name === 'hive_update')) REGISTER[name](server, deps, header);
  }
  ```
- Update the header comment of `src/mcp-optional.ts` to list `hive_update`.
- `src/mcp.ts:244`: `registerOptionalTools(server, deps, header, deps.live()?.config.mcp.off ?? [], isLocal);`
- `McpToolRow.tsx`: add `hive_update: 'plugins.mcp.tool.hive_update'` to `DESCRIPTION` and `hive_update: 'plugins.mcp.effect.passage'` to `EFFECT`. Its comment gains "UPDATE_LINE".
- `src/ui/i18n.ts`: after each language's `'plugins.mcp.tool.hive_task'` (en near line 2906, pt near line 6614):
  - en: `'plugins.mcp.tool.hive_update': 'reports what the session is doing',`
  - pt: `'plugins.mcp.tool.hive_update': 'conta o que a sessão está fazendo',`

**Steps:**
- [ ] Create `test/mcp-update.test.ts`:
  ```ts
  import { test, type TestContext } from 'node:test';
  import assert from 'node:assert/strict';
  import { once } from 'node:events';
  import type { AddressInfo } from 'node:net';
  import express from 'express';
  import { Client } from '@modelcontextprotocol/sdk/client/index.js';
  import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
  import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
  import { localActivityId } from '../src/activities.js';
  import { mountMcp } from '../src/mcp.js';
  import { PROGRESS_PAIR_MESSAGE, PROGRESS_TEXT_MESSAGE, progressProblem, UPDATE_DESCRIPTION } from '../src/mcp-optional.js';
  import { initialState } from '../src/orchestrator.js';
  import { MCP_DEFAULTS, PROGRESS_TEXT_MAX } from '../src/types.js';
  import type { Config, HiveEvent, OptionalTool, State, Task, Worker } from '../src/types.js';
  import { fakeFacts } from './fakes.js';
  import { activityIdOf, withLocal, withWork } from './fixtures/work.js';

  test('progressProblem takes text alone and a valid pair; refuses an empty or blank text, one over the max, a line break, half a pair, done over total, total 0, a negative or non-integer number (F5F62API-3)', () => {
    assert.equal(progressProblem({ text: '  Reviewing the diff  ' }), undefined);
    assert.equal(progressProblem({ text: 'x'.repeat(PROGRESS_TEXT_MAX) }), undefined);
    assert.equal(progressProblem({ text: 'Task 6', done: 6, total: 11 }), undefined);
    assert.equal(progressProblem({ text: 'Starting', done: 0, total: 11 }), undefined);
    for (const text of ['', '   ', 'x'.repeat(PROGRESS_TEXT_MAX + 1), 'one\ntwo', 'one\r\ntwo']) assert.equal(progressProblem({ text }), PROGRESS_TEXT_MESSAGE, JSON.stringify(text));
    const pairs: { done?: number; total?: number }[] = [{ done: 1 }, { total: 3 }, { done: 4, total: 3 }, { done: 0, total: 0 }, { done: -1, total: 3 }, { done: 1.5, total: 3 }, { done: 1, total: 2.5 }];
    for (const pair of pairs) assert.equal(progressProblem({ text: 'ok', ...pair }), PROGRESS_PAIR_MESSAGE, JSON.stringify(pair));
  });

  const ITEM_ID = 'gh:I7';
  const TASK: Task = { item: { itemId: ITEM_ID, id: '7', title: 'Task 7', body: '', url: 'https://github.com/acme/r/issues/7', source: 'gh' }, stage: 'build', boardColumn: 'Ready', auto: true };
  const STAGE_WORKER: Worker = { id: 'w1', runId: 'p1', status: 'working', activityId: activityIdOf(ITEM_ID) };
  const LOCAL_WORKER: Worker = { id: 'w2', runId: 'p2', status: 'working', activityId: localActivityId('hive') };
  const stageState = (): State => withWork({ ...initialState(1), tasks: [TASK], workers: [STAGE_WORKER] }, ITEM_ID);
  const configWith = (off: OptionalTool[]): Config =>
    ({ mcp: { ...MCP_DEFAULTS, off }, comb: { prefix: 'HIVE', sources: [], transitions: [], stages: [], commands: [], hiveSource: true, createIn: 'hive', workspaces: [] } }) as unknown as Config;

  // The workers' MCP as mcp-task.test.ts mounts it, with the dispatched events kept
  async function harness(t: TestContext, state: State, off: OptionalTool[] = [], ptyId = 'p1'): Promise<{ client: Client; events: HiveEvent[] }> {
    const { facts } = fakeFacts();
    const events: HiveEvent[] = [];
    const unused = async (): Promise<never> => { throw new Error('unused'); };
    const app = express().use(express.json());
    mountMcp(app, {
      exec: async () => ({ stdout: '' }), live: () => ({ state, config: configWith(off), sources: new Map() }), poll: async () => undefined,
      dispatch: async (event) => { events.push(event); return []; },
      canClose: () => false, relate: unused, canRelate: () => false, facts, memory: { read: unused, update: unused },
      reviews: { read: unused, update: unused }, notifyReview: () => undefined, localReviews: { read: unused, update: unused }, notifyLocalReview: () => undefined, benchmark: { draft: unused },
    });
    const http = app.listen(0);
    t.after(() => http.close());
    await once(http, 'listening');
    const client = new Client({ name: 'hive-test', version: '0.0.0' });
    const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/hooks/mcp`);
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'x-hive-pty': ptyId } } }));
    t.after(() => client.close());
    return { client, events };
  }

  async function update(client: Client, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const result = (await client.callTool({ name: 'hive_update', arguments: args })) as CallToolResult;
    const [first] = result.content;
    return { text: first?.type === 'text' ? first.text : '', isError: result.isError === true };
  }

  test('hive_update is listed for a stage worker, answers ok and dispatches the trimmed line with its pair and the server\'s time (F5F62API-3)', async (t) => {
    const { client, events } = await harness(t, stageState());
    assert.equal((await client.listTools()).tools.find((tool) => tool.name === 'hive_update')?.description, UPDATE_DESCRIPTION);
    const before = Date.now();
    assert.deepEqual(await update(client, { text: ' Task 6: the reducer rule ', done: 6, total: 11 }), { text: 'ok', isError: false });
    assert.deepEqual(await update(client, { text: 'Reviewing the diff' }), { text: 'ok', isError: false });
    const [paired, alone] = events.map((e) => (e.type === 'update' ? e : undefined));
    const { at, ...rest } = paired?.progress ?? { at: '' };
    assert.deepEqual([paired?.ptyId, rest], ['p1', { text: 'Task 6: the reducer rule', done: 6, total: 11 }]);
    assert.ok(Date.parse(at) >= before && Date.parse(at) <= Date.now(), at);
    assert.deepEqual(Object.keys(alone?.progress ?? {}).sort(), ['at', 'text'], 'no pair: no done, no total');
  });

  test('a bad line is refused with the rule it breaks and dispatches nothing; an unknown worker gets unknown_worker (F5F62API-3)', async (t) => {
    const { client, events } = await harness(t, stageState());
    assert.deepEqual(await update(client, { text: 'a\nb' }), { text: PROGRESS_TEXT_MESSAGE, isError: true });
    assert.deepEqual(await update(client, { text: 'x', done: 3 }), { text: PROGRESS_PAIR_MESSAGE, isError: true });
    assert.deepEqual(events, []);
    const ghost = await harness(t, stageState(), [], 'ghost');
    assert.deepEqual(await update(ghost.client, { text: 'x' }), { text: 'unknown worker', isError: true });
  });

  test('a local session is not offered hive_update, and mcp.off with hive_update leaves it out of a stage worker\'s tools/list (F5F62API-3, decision 9)', async (t) => {
    const local = await harness(t, withLocal({ ...stageState(), workers: [STAGE_WORKER, LOCAL_WORKER] }, 'hive'), [], 'p2');
    assert.equal((await local.client.listTools()).tools.some((tool) => tool.name === 'hive_update'), false);
    const off = await harness(t, stageState(), ['hive_update']);
    assert.equal((await off.client.listTools()).tools.some((tool) => tool.name === 'hive_update'), false);
    const answer = await update(off.client, { text: 'x' });
    assert.equal(answer.isError, true);
    assert.match(answer.text, /Tool hive_update not found/);
  });
  ```
- [ ] Add `'hive_update'` after `'hive_task'` in these enumerations:
  - `test/mcp.test.ts:83` and `:594` (sorted lists)
  - `test/server-mcp.test.ts:62`
  - `test/ui/McpScreen.test.tsx:32`
- [ ] Run `pnpm exec tsc`. It should fail: `progressProblem`, `UPDATE_DESCRIPTION` and the messages do not exist.
- [ ] Implement the `OPTIONAL_TOOLS` entry, `'bad_progress'`, the tool, `REGISTER`, the `isLocal` parameter and its call site, the `McpToolRow` entries and the i18n key.
- [ ] Run these and expect all to pass:
  - `pnpm exec tsc && node --test dist/test/mcp-update.test.js dist/test/mcp.test.js dist/test/mcp-local.test.js dist/test/server-mcp.test.js`
  - `pnpm exec vitest run test/ui/McpScreen.test.tsx`
  - `pnpm test:affected`
- [ ] Commit: `feat: hive_update, the worker's progress tool, switchable in Settings`

## Task 3: The protocol's update block

**Files:** `src/protocol.ts`, `src/server-protocol.ts`, `test/protocol.test.ts`, `test/server-protocol.test.ts`, `test/ui/ProtocolScreen.test.tsx`

**Interfaces (`src/protocol.ts`):**
```ts
// F5F62API-3: the task's card shows the run's progress; only a stage run is told, since the user driving a session sees it already
const UPDATE_LINE = 'While a stage runs, call `hive_update` with one short line on what you are doing whenever you start a new step; when the work has countable parts (plan tasks, files, checks), pass `done` and `total` too.';
export const PROTOCOL_BLOCKS = ['intro', 'task', 'update', 'done', 'result', 'pr', 'ask', 'stop', 'remember', 'why', 'undo'] as const;
/** … session: none leaves the block out of a free session (F5F62API-3). */
export interface ProtocolBlock { id: ProtocolBlockId; stage: string; session?: string; local?: string; tool?: OptionalTool }
// in TEXTS:
update: { stage: UPDATE_LINE, tool: 'hive_update' }, // no session (the user drives it) and no local (no task)
```
- `renderProtocol` already skips a kind whose text is `undefined`, so it does not change.
- `src/server-protocol.ts:38`: `blocks: { id: string; stage: string; session?: string; off: boolean; tool?: OptionalTool }[];`. The UI reads only `block.stage`.

**Steps:**
- [ ] Edit `test/protocol.test.ts`:
  - Add `const UPDATE = 'While a stage runs, call \`hive_update\` with one short line on what you are doing whenever you start a new step; when the work has countable parts (plan tasks, files, checks), pass \`done\` and \`total\` too.';`
  - In `TODAY_STAGE`, change `INTRO, '', TASK,` to `INTRO, '', TASK, UPDATE,`. `TODAY_SESSION` does not change.
  - Line 107: `[['task', 'hive_task'], ['update', 'hive_update'], ['remember', 'hive_remember']]`, and retitle that test "remember, task and update are the blocks a tool drops".
  - Line 156: `['task', 'update', 'done', 'result', 'pr', 'stop']`.
  - Add:
    ```ts
    test('a stage run is told to call hive_update right after hive_task; a free session and a local one are not; hive_update off drops it (F5F62API-3)', () => {
      const lines = STAGE_PROTOCOL.split('\n');
      assert.equal(lines[lines.indexOf(TASK) + 1], UPDATE);
      for (const text of [SESSION_PROTOCOL, LOCAL_PROTOCOL]) assert.equal(text.includes('hive_update'), false);
      assert.equal(renderProtocol('stage', ['hive_update'], []), STAGE_PROTOCOL.replace(`${UPDATE}\n`, ''));
      assert.equal(renderProtocol('session', ['hive_update'], []), SESSION_PROTOCOL);
      assert.equal(renderProtocol('local', ['hive_update'], []), LOCAL_PROTOCOL);
    });
    ```
- [ ] Add `update: 'hive_update'` to `TOOL_OF` in `test/server-protocol.test.ts:92`.
- [ ] In `test/ui/ProtocolScreen.test.tsx:36`, insert `'update'` after `'task'`.
- [ ] Run `pnpm exec tsc && node --test dist/test/protocol.test.js`. It should fail: no update line.
- [ ] Implement the block, the optional `session` and the `ProtocolView` type.
- [ ] Run these and expect all to pass:
  - `pnpm exec tsc && node --test dist/test/protocol.test.js dist/test/server-protocol.test.js dist/test/home-hooks.test.js dist/test/memory.test.js`
  - `pnpm exec vitest run test/ui/ProtocolScreen.test.tsx`
  - `pnpm test:affected`
- [ ] Commit: `feat: the stage protocol tells a run to report its progress`

## Task 4: The task's footer line

**Files:** `src/ui/lib/progress-line.ts`, `src/ui/components/FlowTask.tsx`, `src/ui/i18n.ts`, `test/ui/progress-line.test.ts`, `test/ui/FlowTask.test.tsx`

**Interfaces:**
- `src/ui/lib/progress-line.ts` (new):
  ```ts
  import { t } from '@/i18n';
  import { compact } from '@/lib/usage';
  import type { Worker, WorkerProgress } from '../../types.js';

  const shown = ({ text, done, total }: WorkerProgress): string => (done === undefined || total === undefined ? text : `${done}/${total} · ${text}`);

  /** A working task's footer (F5F62API-3, decision 5): the newest progress among its live workers, as the worker wrote it, and for the
   * title the same line with its age; undefined when none reported one. */
  export function progressLine(workers: readonly Worker[], now: number): { text: string; title: string } | undefined {
    const newest = workers.flatMap((w) => (w.status !== 'empty' && w.progress !== undefined ? [w.progress] : []))
      .reduce<WorkerProgress | undefined>((best, p) => (best === undefined || p.at > best.at ? p : best), undefined); // ISO strings sort by time
    if (newest === undefined) return undefined;
    const text = shown(newest);
    return { text, title: `${text} · ${t('task.progressAge', { time: compact(now - Date.parse(newest.at)) })}` };
  }
  ```
- `src/ui/components/FlowTask.tsx`:
  - `export interface TaskStatus { tone?: Tone; text?: string; title?: string }`
  - In `taskStatus`, right after `byAction`:
    ```ts
    const reported = current === 'working' && !byAction ? progressLine(workersOf(state, task), Date.now()) : undefined; // F5F62API-3: the worker's own line, only while it works
    if (reported) return { tone: 'working', ...reported };
    ```
  - In `FooterStatus`'s status span: `title={status.title ?? (waitFor === undefined ? undefined : t('semaphore.waitTitle', { sem: waitFor }))}`
  - Import `progressLine` from `'@/lib/progress-line'`.
- `src/ui/i18n.ts`, after each language's `'task.setupStep'`:
  - en: `'task.progressAge': 'updated {time} ago',`
  - pt: `'task.progressAge': 'atualizado há {time}',`

**Steps:**
- [ ] Create `test/ui/progress-line.test.ts`:
  ```ts
  import { beforeEach, expect, test } from 'vitest';
  import { setLanguage } from '@/i18n';
  import { progressLine } from '@/lib/progress-line';
  import type { Worker, WorkerProgress } from '../../src/types';

  const NOW = Date.parse('2026-12-03T10:10:00.000Z');
  const PAIR: WorkerProgress = { text: 'Task 6: the reducer rule', done: 6, total: 11, at: '2026-12-03T10:00:00.000Z' };
  const worker = (id: string, extra: Partial<Worker> = {}): Worker => ({ id, runId: `run-${id}`, status: 'working', ...extra });
  beforeEach(() => setLanguage('en'));

  test('a pair reads done/total before the text, and the title adds its age (F5F62API-3)', () => {
    expect(progressLine([worker('a', { progress: PAIR })], NOW)).toEqual({ text: '6/11 · Task 6: the reducer rule', title: '6/11 · Task 6: the reducer rule · updated 10m ago' });
  });

  test('a text with no pair reads the text alone (F5F62API-3)', () => {
    expect(progressLine([worker('a', { progress: { text: 'Reviewing the diff', at: PAIR.at } })], NOW)?.text).toBe('Reviewing the diff');
  });

  test('with several live workers the newest wins; an empty worker and one with none are skipped; none at all is undefined (F5F62API-3)', () => {
    const newer: WorkerProgress = { text: 'Task 7', done: 7, total: 11, at: '2026-12-03T10:05:00.000Z' };
    const stale: WorkerProgress = { text: 'gone', at: '2026-12-03T10:09:00.000Z' };
    expect(progressLine([worker('a', { progress: PAIR }), worker('b', { progress: newer }), worker('c', { status: 'empty', progress: stale }), worker('d')], NOW)?.text).toBe('7/11 · Task 7');
    expect(progressLine([worker('a')], NOW)).toBeUndefined();
  });
  ```
- [ ] In `test/ui/FlowTask.test.tsx`, import `statusText` from `'@/i18n'` beside `setLanguage`, then add:
  ```tsx
  test('a working task whose worker reported progress reads it in the working tone, the full line and its age in the title; a question outranks it (F5F62API-3)', () => {
    const progress = { text: 'Task 6: the reducer rule', done: 6, total: 11, at: new Date(Date.now() - 2 * 60_000).toISOString() };
    const held = task({ workerId: 's1' });
    const reporting = state(held, [working({ progress })]);
    const { rerender } = render(<Flow state={reporting} flow={firstFlow(reporting)} />);
    const line = within(tile()).getByText('6/11 · Task 6: the reducer rule');
    expect(line).toHaveClass('text-working');
    expect(line).toHaveAttribute('title', '6/11 · Task 6: the reducer rule · atualizado há 2m');
    const asked = state(held, [working({ status: 'waiting', question: 'Which base?', progress })]);
    rerender(<Flow state={asked} flow={firstFlow(asked)} />);
    expect(within(tile()).queryByText(/Task 6: the reducer rule/)).not.toBeInTheDocument();
    expect(within(tile()).getByText(statusText('waiting'))).toBeInTheDocument();
  });
  ```
  "No progress keeps `trabalhando`" is already asserted by the face test at line 117.
- [ ] Run `pnpm exec vitest run test/ui/progress-line.test.ts test/ui/FlowTask.test.tsx`. It should fail: the module does not exist and the line is not shown.
- [ ] Implement the helper, the `taskStatus` and `FooterStatus` changes and the i18n key.
- [ ] Run the same vitest command and expect a pass. Then run `pnpm test:affected` and expect green.
- [ ] Commit: `feat: the task's footer shows its worker's progress while it works`

## Task 5: /hive:new-build reports each green plan task

**Files:** `assets/plugin/skills/new-build/SKILL.md.liquid`, `test/plugin.test.ts`

**Change:** in Stage 1, step 1 "**Tasks.**", after "run the test command after every task to confirm it.", insert the following, wrapped at the file's width:

```
   Once a task is green, call `hive_update` with `done` the tasks green
   so far, `total` the plan's tasks and the task's title as `text`; then
   call it once as each later stage starts (code review, security
   review, PR), with one sentence and no `done` or `total`.
```

**Steps:**
- [ ] In `test/plugin.test.ts`, in the `/hive:new-build declares its own variables…` test:
  - Rename it to "…no Hive tool but hive_task (#7) and hive_update…".
  - Add:
    ```ts
    assert.match(text, /Once a task is green, call `hive_update` with `done` the tasks green\s+so far, `total` the plan's tasks and the task's title as `text`/, 'the build reports each green plan task (F5F62API-3)');
    assert.match(text, /\(code review, security\s+review, PR\), with one sentence and no `done` or `total`/);
    ```
  - The forbidden-tool loop at line 267 does not list `hive_update`, so it stays as it is.
- [ ] Run `pnpm exec tsc && node --test dist/test/plugin.test.js`. It should fail.
- [ ] Add the line to the skill.
- [ ] Run the same command and expect a pass. Then run `pnpm test:affected` and expect green. A change outside `src/`/`test/` runs every test; that is expected.
- [ ] Commit: `feat: /hive:new-build reports its progress after each plan task`

---

## Testing Strategy

- **Unit:**
  - `progressProblem` (`test/mcp-update.test.ts`)
  - the reducer's `update` and the continuation clear, plus the log line (`test/orchestrator.test.ts`)
  - `renderProtocol` (`test/protocol.test.ts`)
  - `progressLine` (`test/ui/progress-line.test.ts`)
- **Integration:**
  - the tool through `mountMcp` over real HTTP with the SDK client (`test/mcp-update.test.ts`)
  - the tools/list enumerations through the full server (`test/mcp.test.ts`, `test/server-mcp.test.ts`)
  - the card rendered in its board (`test/ui/FlowTask.test.tsx`)
- **Manual check (walkthrough):**
  1. Run a build stage and watch the card read `n/N · <task title>` after each plan task.
  2. A `hive_ask` shows the question instead; after the answer the progress line comes back.
  3. The next stage starts with no progress.
  4. Switching the tool off in Settings removes it from the session's tools and drops the protocol line.

## Risks & Mitigations

- **Risk:** an enumeration somewhere else lists the tools or the protocol blocks.
  - Mitigation: these were found by search and are updated in their task: `mcp.test.ts:83/594`, `server-mcp.test.ts:62`, `McpScreen.test.tsx:32`, `protocol.test.ts:107/156`, `server-protocol.test.ts:92`, `ProtocolScreen.test.tsx:36`. `tsc` catches the exhaustive `Record`s and switches (`REGISTER`, `DESCRIPTION`, `EFFECT`, `describeEvent`, `reduce`).
- **Risk:** progress text leaking into logs or facts.
  - Mitigation: `describeEvent` names the pty only (tested), and `recorded()` writes no text.
- **Risk:** a stale fraction on the next stage.
  - Mitigation: a new run builds a fresh `Worker`, and the in-place continuation clears `progress` (tested).

## Assumptions

1. `progressLine` takes `(workers, now)` rather than `(task, state)`. `taskStatus` passes `workersOf(state, task)`, which keeps the helper pure and testable without state fixtures.
2. `registerOptionalTools` gains an `isLocal: boolean` parameter and only `hive_update` reads it. An unknown worker is not local, so it still gets the tool and is answered `unknown_worker`, as every tool does.
3. `done` and `total` are plain `z.number()` in the schema. Integers and ranges are checked by `progressProblem`, so every bad input is refused as `bad_progress`, not as a schema error. A line break anywhere in the raw text, a trailing one included, is refused. The stored text is trimmed.
4. The `update` block sits right after `task`. It has a stage text only, so `ProtocolBlock.session` and `ProtocolView.blocks[].session` become optional. The protocol screen reads only `stage`.
5. The spec says the list row shares `taskStatus`, but the code disagrees: `TaskListRow` shows `statusText(status)` only, so it gets no progress. `OutsideCard`, which does call `taskStatus`, gets it.
6. The tooltip reads `<line> · updated <age> ago`, with the age from the existing `compact`.
7. The Settings row and its i18n key land with the tool (Task 2), because `DESCRIPTION` and `EFFECT` are typed `Record<OptionalTool, …>`.
8. No change to `state-store.ts`: `normalizeWorker` keeps only the fields it names, so `progress` never survives a restart.
9. No plugin version bump and no `changelog.yaml` note: the changelog says notes are written with the release that bumps the version.

## Success Criteria

- [ ] `hive_update { text: "Task 6: the reducer rule", done: 6, total: 11 }` makes the card read `6/11 · Task 6: the reducer rule` in the working tone, and the next call replaces it.
- [ ] A question shows the waiting line and the progress returns once the worker is working again.
- [ ] An in-place continuation, and any new run, starts with no progress.
- [ ] Settings lists `hive_update` with a switch. Off, the tool is absent from tools/list and the stage protocol has no update line.
- [ ] `/hive:new-build` tells its worker to call `hive_update` after each green plan task.
- [ ] `pnpm test:affected` is green after every task.
