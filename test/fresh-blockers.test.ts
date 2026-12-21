import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce } from '../src/orchestrator.js';

// #1256: a task of a source whose blockers can be stale between full passes is read live before the fill starts it.

test('setWorkspaces carries the read-before-start sources into state; the initial state has none (#1256)', () => {
  assert.deepEqual(initialState(1).readBeforeStart, []);
  const next = reduce(initialState(1), { type: 'setWorkspaces', workspaces: ['hive'], sourceWorkspaces: {}, commands: { hive: [] }, workspaceColors: {}, workspaceMachines: {}, readBeforeStart: ['sprint'] }).state;
  assert.deepEqual(next.readBeforeStart, ['sprint']);
});
