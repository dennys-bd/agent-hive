import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, READS_BEFORE_START, SOURCE_TYPES, workspaceScope } from '../src/config.js';
import type { ClickupScopePath } from '../src/types.js';
import { combConfig, FIXED, STAGES } from './fakes.js';

const LIST_SCOPE: ClickupScopePath = { space: '701', folders: ['801'], list: '901' };
const CLICKUP_SOURCE = {
  type: 'clickup', team: '9001', scope: LIST_SCOPE, createList: '901', filter: [], epics: 'run', epicFollows: 'behind', switchAt: 'fila', subtasks: true,
};
const clickup = (patch: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => combConfig({ source: { ...CLICKUP_SOURCE, ...patch }, ...extra });
const field = (key: string): RegExp => new RegExp(`"comb\\.sources\\[0\\]\\.${key.replace(/[.[\]]/g, '\\$&')}"`);
const refusal = (key: string, what: string) => ({ message: `hive.config.json: "comb.sources[0].${key}" ${what}` });

// Two sources, `board` then `sprint`, and a stage that reads both: the flow's parser refuses a source no stage enters from
const BOTH = [{ ...STAGES[0], from: { board: ['Ready'], sprint: ['Ready'] } }];
const pair = (board: ClickupScopePath, sprint: ClickupScopePath, sprintTeam = '9001') => combConfig({ sources: [
  { ...CLICKUP_SOURCE, name: 'board', qualifyId: false, taskProps: FIXED, scope: board, createList: board.list ?? '901' },
  { ...CLICKUP_SOURCE, name: 'sprint', qualifyId: false, taskProps: FIXED, team: sprintTeam, scope: sprint, createList: sprint.list ?? '901' },
], stages: BOTH });

test('a clickup source with every key parses as written, on a Space, a Folder, a subfolder and a List (#1247)', () => {
  for (const scope of [{ space: '701', folders: [] }, { space: '701', folders: ['801'] }, { space: '701', folders: ['801', '802'] }, LIST_SCOPE, { space: '701', folders: [], list: '901' }]) {
    assert.deepEqual(parseConfig(clickup({ scope })).comb.sources[0], { ...CLICKUP_SOURCE, scope, name: 'board', qualifyId: false, taskProps: FIXED }, JSON.stringify(scope));
  }
});

test('each missing key of a clickup source is refused, naming it (#1247)', () => {
  for (const key of ['team', 'scope', 'createList', 'filter', 'taskProps', 'epics', 'epicFollows', 'switchAt', 'subtasks']) {
    assert.throws(() => parseConfig(clickup({ [key]: undefined })), field(key), key);
  }
});

test('a malformed id, scope or toggle is refused in the key\'s own words (#1247)', () => {
  const isId = 'must be a ClickUp id';
  const foldersRule = 'must be an array of distinct ClickUp ids, from the top Folder down';
  const refused: [Record<string, unknown>, string, string][] = [
    [{ team: 9001 }, 'team', isId], [{ team: 'a/b' }, 'team', isId], [{ createList: '' }, 'createList', isId],
    [{ scope: '701' }, 'scope', 'must be { "space": id, "folders": [ids], "list": id or absent }'], [{ scope: ['701'] }, 'scope', 'must be { "space": id, "folders": [ids], "list": id or absent }'],
    [{ scope: { folders: [] } }, 'scope.space', isId], [{ scope: { ...LIST_SCOPE, list: null } }, 'scope.list', isId],
    [{ scope: { space: '701' } }, 'scope.folders', foldersRule], [{ scope: { space: '701', folders: ['801', '801'] } }, 'scope.folders', foldersRule],
    [{ scope: { space: '701', folders: ['8 1'] } }, 'scope.folders', foldersRule],
    [{ createList: '902' }, 'createList', 'must be the scope\'s own list'], [{ subtasks: 'yes' }, 'subtasks', 'must be a boolean'],
  ];
  for (const [patch, key, what] of refused) assert.throws(() => parseConfig(clickup(patch)), refusal(key, what), JSON.stringify(patch));
});

test('a createList other than the scope parses when the scope is no List (#1247)', () => {
  assert.doesNotThrow(() => parseConfig(clickup({ scope: { space: '701', folders: ['801'] }, createList: '902' })));
});

test('a milestone or repository rule is refused naming the type (#1247)', () => {
  for (const criterion of ['milestone', 'repository']) {
    assert.throws(() => parseConfig(clickup({ filter: [{ field: criterion, op: 'any', values: ['x'] }] })),
      refusal('filter[0].field', `"${criterion}" is not a criterion of a clickup source`));
  }
  const filter = [{ field: 'assignee', op: 'any', values: ['@me'] }, { field: 'projectField', name: 'Priority', op: 'any', values: ['high'] }];
  assert.deepEqual(parseConfig(clickup({ filter })).comb.sources[0].filter, filter);
});

test('a clickup source\'s onFinish takes close, delete and archive, and refuses remove naming it and the type (#1250)', () => {
  const finishing = (type: string) => [{ ...STAGES[0], onFinish: { board: [{ type }] } }];
  for (const type of ['close', 'delete', 'archive']) assert.doesNotThrow(() => parseConfig(clickup({}, { stages: finishing(type) })), type);
  assert.throws(() => parseConfig(clickup({}, { stages: finishing('remove') })), /"remove" is not supported by source board \(clickup\): move, close, delete, archive/);
});

test('the same scope twice is accepted, its Folders written differently too, and so are nested scopes of two teams (#1247)', () => {
  const moved = { ...LIST_SCOPE, folders: ['801', '802'] };
  for (const config of [pair(LIST_SCOPE, LIST_SCOPE), pair(LIST_SCOPE, moved), pair({ space: '701', folders: ['801'] }, { space: '701', folders: ['802'] }), pair({ space: '701', folders: [] }, LIST_SCOPE, '9002')]) {
    assert.doesNotThrow(() => parseConfig(config));
  }
});

test('a scope inside another of the same team is refused naming both, in either order in the file (#1247)', () => {
  const inner = { space: '701', folders: ['801', '802'], list: '901' };
  const why = 'both would list the same tasks. Give them the same scope, or two that do not overlap';
  for (const outer of [{ space: '701', folders: [] }, { space: '701', folders: ['801'] }, { space: '701', folders: ['801', '802'] }]) {
    assert.throws(() => parseConfig(pair(outer, inner)), { message: `hive.config.json: "comb.sources[1].scope" of sprint is inside the scope of board: ${why}` });
    assert.throws(() => parseConfig(pair(inner, outer)), { message: `hive.config.json: "comb.sources[0].scope" of board is inside the scope of sprint: ${why}` });
  }
});

test('workspaceScope names a clickup source among the sources read before a start, and READS_BEFORE_START has every type (#1256)', () => {
  assert.deepEqual(workspaceScope(parseConfig(clickup())).readBeforeStart, ['board']);
  assert.deepEqual(Object.keys(READS_BEFORE_START).sort(), [...SOURCE_TYPES].sort());
  assert.deepEqual(SOURCE_TYPES.filter((type) => READS_BEFORE_START[type]), ['clickup']);
});
