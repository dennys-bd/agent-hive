import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyOf } from '../src/activities.js';
import { documentCopier } from '../src/document-copy.js';
import { parseConfig } from '../src/config.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { CopiedKind, HiveEvent, SourceDocuments, State, Task } from '../src/types.js';
import { withWork } from './fixtures/work.js';
import { combConfig, fakeLog, GITHUB_ENTRY } from './fakes.js';

// #1262: a document's copy on the task's item, over the real reducer

const ID = 'board:1';
const task: Task = { item: { itemId: ID, id: '1', title: 'T', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' }, stage: 'dev', boardColumn: 'Ready', auto: true, workspace: 'hive' };
const commentAt = (id: string) => ({ id, url: `https://github.com/o/r/issues/1#${id}` });
const copied = (id: string) => ({ commentId: id, url: commentAt(id).url });

interface Rig { copy(kind?: CopiedKind): Promise<void>; calls: string[]; lines: string[]; state(): State; write(kind: CopiedKind, text: string): void; documents: Partial<SourceDocuments> }

function rig({ on = true, item = task.item, has = true }: { on?: boolean; item?: Task['item']; has?: boolean } = {}): Rig {
  const parsed = parseConfig(combConfig({ sources: [GITHUB_ENTRY] }));
  const config = { ...parsed, comb: { ...parsed.comb, workspaces: parsed.comb.workspaces.map((w) => ({ ...w, copyDocuments: on })) } };
  let state: State = withWork({ ...initialState(1), tasks: [{ ...task, item }] }, ID, {}, { result: { design: 'one' } });
  const calls: string[] = [];
  const { log, lines } = fakeLog();
  const own: Partial<SourceDocuments> = {};
  const documents: SourceDocuments = {
    create: async (id, body) => { calls.push(`create ${id} ${body}`); return own.create ? own.create(id, body) : commentAt('c1'); },
    edit: async (id, comment, body) => { calls.push(`edit ${comment} ${body}`); return own.edit ? own.edit(id, comment, body) : commentAt(comment); },
  };
  const dispatch = async (event: HiveEvent): Promise<void> => { state = reduce(state, event).state; };
  const copier = documentCopier({
    live: () => ({ state, config, sources: new Map([['board', has ? { documents } : {}]]) }), dispatch, log,
    retryOf: async () => undefined, now: () => new Date('2026-12-20T10:00:00.000Z'),
  });
  const write = (kind: CopiedKind, text: string): void => { state = { ...state, activityRecords: state.activityRecords.map((r) => ({ ...r, result: { ...r.result, [kind]: text } })) }; };
  return { copy: (kind = 'design') => copier(ID, kind), calls, lines, state: () => state, write, documents: own };
}

test('the first copy creates, the next edits the same comment, and one gone from the source is created again (#1262)', async () => {
  const r = rig();
  await r.copy();
  r.write('design', 'two');
  await r.copy();
  r.documents.edit = async () => undefined;
  r.documents.create = async () => commentAt('c2');
  await r.copy();
  assert.deepEqual(r.calls, [`create ${ID} one`, 'edit c1 two', 'edit c1 two', `create ${ID} two`]);
  assert.deepEqual(copyOf(r.state(), ID, 'design'), copied('c2'));
});

test('nothing is called with the switch off, for a task of the Hive, a source with no documents, or a kind not written (#1262)', async () => {
  const { source: _source, ...local } = task.item;
  for (const r of [rig({ on: false }), rig({ item: local }), rig({ has: false })]) {
    const before = r.state();
    await r.copy();
    assert.deepEqual([r.calls, r.state(), r.lines], [[], before, []]);
  }
  const unwritten = rig();
  await unwritten.copy('brief');
  assert.deepEqual(unwritten.calls, []);
});

test('two writes at once make one comment, holding the last text (#1262)', async () => {
  const r = rig();
  const first = r.copy();
  r.write('design', 'two');
  await Promise.all([first, r.copy()]);
  assert.equal(r.calls.filter((c) => c.startsWith('create')).length, 1);
  assert.equal(r.calls.at(-1), 'edit c1 two');
});

test('a refusal is logged and kept, never thrown; a retry that works clears it, and so does one with nothing left to copy (#1262)', async () => {
  const r = rig();
  r.documents.create = async () => { throw new Error('HTTP 502'); };
  await r.copy();
  assert.deepEqual(copyOf(r.state(), ID, 'design'), { failedAt: '2026-12-20T10:00:00.000Z' });
  assert.deepEqual(r.lines, [`ERROR copy design of ${ID}: HTTP 502`]);
  r.documents.create = async () => commentAt('c1');
  await r.copy();
  assert.deepEqual(copyOf(r.state(), ID, 'design'), copied('c1'));
  r.documents.edit = async () => { throw new Error('HTTP 502'); };
  await r.copy();
  assert.deepEqual(copyOf(r.state(), ID, 'design'), { ...copied('c1'), failedAt: '2026-12-20T10:00:00.000Z' }, 'the comment is still there, with the older text (#1315)');
  r.write('design', '');
  await r.copy();
  assert.deepEqual(copyOf(r.state(), ID, 'design'), copied('c1'));
});
