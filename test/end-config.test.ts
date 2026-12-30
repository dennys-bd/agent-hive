import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE, parseConfig, workspaceScope } from '../src/config.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { configFrom } from '../src/settings-save.js';
import { citedColumns } from '../src/tasks.js';
import type { FlowEnd } from '../src/types.js';
import { combConfig, GITHUB_ENTRY, move } from './fakes.js';
import { tempDir } from './temp-dir.js';

// #1393: comb.end, what the end does on each source and whether it deletes the activity
const END: FlowEnd = { sources: { board: [move('Done'), { type: 'close' }, { type: 'archive' }], hive: [{ type: 'close' }] }, deleteActivity: true };
const raw = (end?: unknown): Record<string, unknown> => {
  const base = combConfig({ sources: [GITHUB_ENTRY] }) as { comb: object };
  return { ...base, comb: { ...base.comb, ...(end === undefined ? {} : { end }) } };
};

test('comb.end is optional and reads as nothing on every source and no deletion; a full one parses as written (#1393)', () => {
  assert.deepEqual(parseConfig(raw()).comb.end, { sources: {}, deleteActivity: false });
  assert.deepEqual(parseConfig(raw(END)).comb.end, END);
});

test('a wrong comb.end names its field (#1393)', () => {
  const refused = (end: unknown, field: RegExp): void => { assert.throws(() => parseConfig(raw(end)), field); };
  refused([], /"comb\.end"/);
  refused({ deleteActivity: false }, /"comb\.end\.sources"/);
  refused({ sources: {} }, /"comb\.end\.deleteActivity"/);
  refused({ sources: {}, deleteActivity: 'yes' }, /"comb\.end\.deleteActivity"/);
  refused({ sources: { nope: [{ type: 'close' }] }, deleteActivity: false }, /"comb\.end\.sources\.nope"/);
  refused({ sources: { board: [] }, deleteActivity: false }, /"comb\.end\.sources\.board"/);
  refused({ sources: { board: [{ type: 'nuke' }] }, deleteActivity: false }, /"comb\.end\.sources\.board\[0\]\.type"/);
  refused({ sources: { board: [{ type: 'close' }, { type: 'close' }] }, deleteActivity: false }, /"comb\.end\.sources\.board\[1\]\.type"/);
  refused({ sources: { board: [{ type: 'archive' }, { type: 'close' }] }, deleteActivity: false }, /"comb\.end\.sources\.board\[0\]\.type"/);
  refused({ sources: { hive: [{ type: 'archive' }] }, deleteActivity: false }, /"comb\.end\.sources\.hive\[0\]\.type"/);
});

test('the end reaches the state with the workspaces, on every save (#1393)', () => {
  const scope = workspaceScope(parseConfig(raw(END)));
  assert.deepEqual(scope.end, END);
  assert.deepEqual(reduce(initialState(0), { type: 'setWorkspaces', ...scope }).state.end, END);
});

test('a column only the end moves to is one the config cites, so the adapter accepts the write (#1393)', () => {
  assert.deepEqual(citedColumns([], [], 'board', END), [{ column: 'Done', by: 'end.sources' }]);
  assert.deepEqual(citedColumns([], [], 'other', END), []);
});

test('a save without end keeps the saved one; a renamed source carries its entry and a removed one drops it (#1393)', async (t) => {
  const home = await tempDir(t, 'end-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(raw(END)));
  const saved = await configFrom(home, { prefix: 'HIVE' });
  assert.deepEqual(saved.comb.end, END);
  const none: FlowEnd = { sources: {}, deleteActivity: false };
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', end: none })).comb.end, none, 'a sent one wins');
  const flows = (from: Record<string, string[]>) => [{ name: 'main', stages: [{ name: 'fila', from }], transitions: [] }]; // every source needs a stage it feeds; fila is GITHUB_ENTRY's switchAt
  const renamed = { ...GITHUB_ENTRY, name: 'work' };
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', flows: flows({ work: ['Ready'] }), sources: [renamed], renames: { board: 'work' } })).comb.end?.sources, { work: END.sources.board, hive: END.sources.hive });
  assert.deepEqual((await configFrom(home, { prefix: 'HIVE', flows: flows({}), sources: [] })).comb.end?.sources, { hive: END.sources.hive });
});
