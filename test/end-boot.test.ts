import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf } from '../src/activities.js';
import { frozenState } from '../src/benchmark/run-mode.js';
import { hydrate } from '../src/hydrate.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import { loadState, saveState } from '../src/state-store.js';
import { advance } from '../src/transit.js';
import { transitionKey } from '../src/transitions.js';
import { END, type Activity, type Effect, type Stage, type State, type Task, type Transition } from '../src/types.js';
import { HOUR_MS } from '../src/usage.js';
import { move } from './fakes.js';
import { flowed } from './fixtures/main-flow.js';
import { savedActivityId, withWork } from './fixtures/work.js';
import { tempDir } from './temp-dir.js';

// #1429: an end the Hive's restart interrupted, across a quit, state.json and the boot event
const ID = 'board:I1';
const CHILD = 'board:C1';
const WORK_ID = savedActivityId(1); // a saved file keeps only a uuid
const LOST = 'a ação na source não terminou';
const WORK: Partial<Activity> = { id: WORK_ID, worktree: '/w', branch: 'hive/1-one' };
const TASK: Task = { item: { itemId: ID, id: '1', title: 'One', body: '', url: 'https://github.com/acme/r/issues/1', source: 'board' }, stage: 'Build', boardColumn: 'Ready', auto: true, workspace: 'hive' };
const BUILD: Stage = { name: 'Build', from: { board: ['Ready'] }, prompt: '/build {url}' };
const DONE: Stage = { name: 'Done', from: { board: ['Done'] }, action: 'deleteActivity', after: '12h' };

const base = (): State => ({ ...initialState(0), workspaces: ['hive'], syncs: { board: {} } });
const taskIn = (state: State): Task | undefined => state.tasks.find((c) => c.item.itemId === ID);
const errorIn = (state: State): string | undefined => activityOf(state, ID)?.error;
const boot = (state: State): Reduced => reduce(state, { type: 'boot' });
// What an end writes, in order; the kills and the files of a closed terminal are not its order
const trace = (effects: Effect[]): string[] => effects.flatMap((e) => {
  if (e.type === 'setColumn') return [`move ${e.column}`];
  if (e.type === 'sourceAction') return [`${e.action.type} ${e.end ?? 'no end'}`];
  return e.type === 'deleteActivity' ? ['deleteActivity'] : [];
});
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const entered = (state: State, ms: number): State => ({ ...state, tasks: state.tasks.map((c) => (c.item.itemId === ID ? { ...c, enteredAt: ago(ms) } : c)) });

// The Hive quits and the next one loads its file: the items come back from the read model, the rest from the config, as bootHiveMode does
async function reloaded(t: TestContext, state: State): Promise<State> {
  const home = await tempDir(t, 'end-boot-');
  await saveState(home, reduce(state, { type: 'quit' }).state);
  const loaded = await loadState(home);
  const tasks = hydrate(loaded.tasks, state.tasks.map((c) => ({ item: c.item, column: c.boardColumn })));
  return { ...loaded, tasks, workspaces: state.workspaces, sourceWorkspaces: state.sourceWorkspaces, ...(state.end === undefined ? {} : { end: state.end }) };
}

// The delivery flow's Done: deleteActivity after 12h, its transition to the end archiving. An epic with no activity, and a leaf with a worktree
const ARCHIVES: Transition = { from: 'Done', to: END, when: 'done', sources: { board: [{ type: 'archive' }] } };
const TO_DONE: Transition = { from: 'Build', to: 'Done', when: 'done' };
type Kind = 'epic' | 'leaf';
function inDone(kind: Kind): State {
  const leaf: Task = { ...TASK, stage: 'Done', boardColumn: 'Done', enteredAt: ago(HOUR_MS) };
  const state: State = { ...base(), ...flowed([BUILD, DONE], [TO_DONE, ARCHIVES]) };
  if (kind === 'leaf') return withWork({ ...state, tasks: [leaf] }, ID, WORK);
  const epic: Task = { ...leaf, item: { ...leaf.item, children: [CHILD], epic: { follows: 'behind', switchAt: 'Build', deleteActivity: false } } };
  const child: Task = { ...leaf, item: { ...TASK.item, itemId: CHILD, id: '2', parent: ID }, enteredAt: ago(0) };
  return { ...state, tasks: [epic, child] };
}
// The next event once the stage is due: the epic pass ends an epic; a leaf deletes its activity first, and git's answer ends it
function reachSource(state: State, kind: Kind): Reduced {
  const next = reduce(state, { type: 'setSignal', signal: 'green' });
  if (kind === 'epic') return next;
  assert.deepEqual(trace(next.effects), ['deleteActivity']);
  return reduce(next.state, { type: 'activityDeleted', activityId: WORK_ID });
}

for (const kind of ['epic', 'leaf'] as const) {
  test(`${kind}: a quit before after passes leaves the end for when the stage is due (#1429)`, async (t) => {
    const booted = boot(await reloaded(t, inDone(kind)));
    assert.deepEqual([trace(booted.effects), taskIn(booted.state)?.leaving, errorIn(booted.state)], [[], undefined, undefined]);
    const due = reachSource(entered(booted.state, 13 * HOUR_MS), kind);
    assert.deepEqual([trace(due.effects), errorIn(due.state)], [['archive last'], undefined]);
  });

  test(`${kind}: after passed while the Hive was off, and the end runs once (#1429)`, async (t) => {
    const booted = boot(entered(await reloaded(t, inDone(kind)), 13 * HOUR_MS));
    assert.deepEqual(trace(booted.effects), kind === 'epic' ? ['archive last'] : []);
    const ending = kind === 'epic' ? booted : reachSource(booted.state, kind);
    assert.deepEqual([trace(ending.effects), taskIn(ending.state)?.leaving, errorIn(ending.state)], [['archive last'], true, undefined]);
    assert.deepEqual(trace(reduce(ending.state, { type: 'setSemaphores', semaphores: {} }).effects), []);
  });

  test(`${kind}: an end interrupted in its source actions runs them again; a refusal is red for good (#1429)`, async (t) => {
    const ending = reachSource(entered(inDone(kind), 13 * HOUR_MS), kind).state;
    const booted = boot(await reloaded(t, ending));
    assert.deepEqual([trace(booted.effects), taskIn(booted.state)?.leaving, errorIn(booted.state)], [['archive last'], true, undefined]);
    assert.equal(taskIn(reduce(booted.state, { type: 'closeTask', taskId: ID, confirmed: true }).state), undefined);
    const refused = reduce(booted.state, { type: 'sourceActionFailed', taskId: ID, message: 'no rights', leaving: true }).state;
    const again = boot(await reloaded(t, refused));
    const task = taskIn(again.state);
    assert.deepEqual([trace(again.effects), task?.leaving, task?.ending, errorIn(again.state)], [[], undefined, transitionKey(ARCHIVES), 'no rights']);
  });
}

// An end that deletes the activity itself (#1393), then moves, closes and archives
const OUT: Transition = { from: 'Build', to: END, when: 'done', sources: { board: [move('Shipped'), { type: 'archive' }] } };
const LIST = ['move Shipped', 'close step', 'archive last'];
const building = (work?: Partial<Activity>): State => {
  const state: State = { ...base(), ...flowed([BUILD], [OUT]), tasks: [TASK], end: { sources: { board: [{ type: 'close' }] }, deleteActivity: true } };
  return work === undefined ? state : withWork(state, ID, work);
};
const ended = (state: State) => advance(state, state.tasks[0], { trigger: 'done' });
const withFields = (state: State, fields: Partial<Task>): State => ({ ...state, tasks: state.tasks.map((c) => ({ ...c, ...fields })) });

test('an end interrupted in the deletion deletes again, and only then writes the source (#1429)', async (t) => {
  const booted = boot(await reloaded(t, ended(building(WORK)).state));
  assert.deepEqual([trace(booted.effects), activityOf(booted.state, ID)?.deleting, errorIn(booted.state)], [['deleteActivity'], true, undefined]);
  assert.deepEqual(trace(reduce(booted.state, { type: 'activityDeleted', activityId: WORK_ID }).effects), LIST);
});

test('a move the source never showed is written again, first; one a poll confirmed or one off the project is not (#1429)', async (t) => {
  const out = ended(building());
  assert.deepEqual(trace(out.effects), LIST);
  assert.deepEqual(trace(boot(await reloaded(t, out.state)).effects), LIST);
  assert.deepEqual(trace(boot(withFields(out.state, { columnWrite: undefined })).effects), ['close step', 'archive last']);
  assert.deepEqual(trace(boot(withFields(out.state, { outOfListing: 'project' })).effects), ['close step', 'archive last']);
});

test('a deletion git refused is not tried again, its error dismissed or not (#1429)', async (t) => {
  const failed = reduce(ended(building(WORK)).state, { type: 'deleteActivityFailed', activityId: WORK_ID, message: 'has changes' }).state;
  const booted = boot(await reloaded(t, failed));
  assert.deepEqual([trace(booted.effects), errorIn(booted.state), taskIn(booted.state)?.ending], [[], 'has changes', transitionKey(OUT)]);
  const dismissed = reduce(booted.state, { type: 'dismissError', taskId: ID }).state;
  const again = boot(await reloaded(t, dismissed));
  assert.deepEqual([trace(again.effects), errorIn(again.state), taskIn(again.state)?.leaving], [[], undefined, undefined]);
});

test('a finish outside the flow is resumed from its empty key (#1429)', () => {
  const { stage: _stage, ...outside } = TASK;
  const booted = boot({ ...building(), tasks: [{ ...outside, leaving: true, ending: '' }] });
  assert.deepEqual([trace(booted.effects), taskIn(booted.state)?.leaving, taskIn(booted.state)?.ending], [['close last'], true, '']);
});

test('a leaving action that was no end stays an error on boot (#286, #1429)', () => {
  const booted = boot(withFields(building(), { leaving: true }));
  assert.deepEqual([trace(booted.effects), taskIn(booted.state)?.leaving, errorIn(booted.state)], [[], undefined, LOST]);
});

test('boot leaves the state it is given as it was (#1429)', () => {
  const { state } = ended(building(WORK));
  const copy = structuredClone(state);
  boot(state);
  assert.deepEqual(state, copy);
});

test('a frozen run resumes no end (#475, #1429)', () => {
  const booted = boot(frozenState(ended(building(WORK)).state));
  assert.deepEqual([trace(booted.effects), taskIn(booted.state)?.leaving, errorIn(booted.state)], [[], undefined, undefined]);
});
