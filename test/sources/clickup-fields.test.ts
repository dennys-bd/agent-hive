import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ItemNotOnSourceError, PartialWriteError } from '../../src/field-values.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { type ClickupFieldsContext, createClickupFields } from '../../src/sources/clickup-fields.js';
import type { ClickupCall, ClickupTask } from '../../src/sources/clickup-queries.js';
import type { ProjectItem } from '../../src/types.js';
import { fakeClickupApi, task, TEAM } from './clickup-fakes.js';

const LIST = { id: '901', name: 'Sprint', statuses: [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'done', type: 'closed', orderindex: 1 }] };
const TEAMS = { teams: [{ id: TEAM, members: [{ user: { id: 1, username: 'Ana Lima' } }, { user: { id: 2, username: 'Bia Reis' } }] }] };
const SPACE_TAGS = { tags: [{ name: 'api' }, { name: 'web' }, { name: 'a/b' }] };
const POINTS = { id: 'f-1', name: 'Points', type: 'number', type_config: {}, value: '3' };
const WEB = { id: 'f-2', name: 'Site', type: 'url', type_config: {} };
const ROW = { itemId: 'a' } as ProjectItem; // what keep answers is the adapter's: only passed through here
const reads = (t: ClickupTask): Record<string, unknown[]> => ({ 'GET /v2/task/a': [t], 'GET /v2/list/901': [LIST], 'GET /v2/team': [TEAMS], 'GET /v2/space/701/tag': [SPACE_TAGS] });

interface Made { fields: ReturnType<typeof createClickupFields>; sent: string[]; bodies: unknown[]; kept: ClickupTask[]; moved: string[] }
function made(answers: Record<string, unknown[]>, clock = { now: 0 }, over: Partial<ClickupFieldsContext> = {}): Made {
  const fake = fakeClickupApi(answers);
  const kept: ClickupTask[] = [];
  const moved: string[] = [];
  const ctx: ClickupFieldsContext = {
    call: fake.call as ClickupCall, team: TEAM, timezone: async () => 'America/Sao_Paulo', now: () => clock.now,
    keep: async (t) => { kept.push(t); return { row: ROW, entry: undefined }; },
    move: async (_id, column) => { moved.push(column); return task('a', 9, { status: { status: column, type: 'custom' } }); },
    ...over,
  };
  return { fields: createClickupFields(ctx), sent: fake.sent, bodies: fake.bodies, kept, moved };
}

test('a write after the route\'s fresh read costs 2 requests: the write and the task\'s re-read (#1253)', async () => {
  const before = task('a', 1, { custom_fields: [POINTS] });
  const m = made({ ...reads(before), 'POST /v2/task/a/field/f-1': [{}], 'GET /v2/task/a': [before, task('a', 2, { custom_fields: [{ ...POINTS, value: '5' }] })] });
  await m.fields.fieldsOf('a', { fresh: true });
  const count = m.sent.length;
  const written = await m.fields.setField('a', 'Points', 5);
  assert.deepEqual(m.sent.slice(count), ['POST /v2/task/a/field/f-1', 'GET /v2/task/a']);
  assert.deepEqual(m.bodies, [{ value: 5 }]);
  assert.equal(written.fields.find((f) => f.name === 'Points')?.value, 5);
  assert.equal(written.row, ROW);
  assert.equal(m.kept.length, 1);
});

test('a write reads by itself past 10 seconds, after a read that was not fresh, and for a second write (#1253)', async () => {
  const t = task('a', 1);
  const clock = { now: 0 };
  const m = made({
    'GET /v2/task/a': [t, t, t, t, t, t], 'GET /v2/list/901': [LIST, LIST, LIST], 'GET /v2/team': [TEAMS, TEAMS, TEAMS], 'GET /v2/space/701/tag': [SPACE_TAGS, SPACE_TAGS, SPACE_TAGS],
    'PUT /v2/task/a': [{}, {}],
  }, clock);
  await m.fields.fieldsOf('a', { fresh: true });
  clock.now = 10_001;
  await m.fields.setField('a', 'Priority', 'high');
  await m.fields.setField('a', 'Priority', null);
  assert.equal(m.sent.filter((s) => s === 'GET /v2/list/901').length, 3, 'the fresh read, then one per write');
  assert.deepEqual(m.bodies, [{ priority: 2 }, { priority: null }]);
});

test('Status moves the task and is not read again; the due date, the people and the tags write their own way (#1253)', async () => {
  const t = task('a', 1, { tags: [{ name: 'api' }] });
  const m = made({
    'GET /v2/task/a': [t, t, t, t, t, t, t], 'GET /v2/list/901': Array(4).fill(LIST), 'GET /v2/team': Array(4).fill(TEAMS), 'GET /v2/space/701/tag': Array(4).fill(SPACE_TAGS),
    'PUT /v2/task/a': [{}, {}], 'POST /v2/task/a/tag/web': [{}], 'DELETE /v2/task/a/tag/api': [{}],
  });
  await m.fields.setField('a', 'Status', 'done');
  assert.deepEqual(m.moved, ['done']);
  assert.equal(m.sent.filter((s) => s === 'GET /v2/task/a').length, 1, 'the move answered the task');
  await m.fields.setField('a', 'Due date', '2026-12-26');
  await m.fields.setField('a', 'Assignees', ['Bia Reis']);
  await m.fields.setField('a', 'Tags', ['web']);
  assert.deepEqual(m.bodies, [{ due_date: Date.UTC(2026, 11, 26, 15), due_date_time: false }, { assignees: { add: [2], rem: [1] } }]);
  assert.ok(m.sent.includes('POST /v2/task/a/tag/web') && m.sent.includes('DELETE /v2/task/a/tag/api'));
});

test('ClickUp\'s refusals read in the Hive\'s words; a rate limit passes through (#1253)', async () => {
  const t = task('a', 1, { custom_fields: [POINTS, WEB] });
  const refused = async (name: string, value: string | number | string[], answer: unknown): Promise<unknown> => {
    const key = name === 'Points' ? 'POST /v2/task/a/field/f-1' : name === 'Site' ? 'POST /v2/task/a/field/f-2' : 'PUT /v2/task/a';
    const m = made({ ...reads(t), [key]: [answer] });
    return m.fields.setField('a', name, value).then(() => 'written', (err: unknown) => err);
  };
  assert.equal(((await refused('Site', 'nope', new ClickupHttpError(400, 'FIELD_010'))) as Error).message, '"Site" takes a URL');
  assert.equal(((await refused('Points', 4, new ClickupHttpError(400, 'FIELD_033'))) as Error).message,
    'ClickUp refused the change to "Points" (HTTP 400, FIELD_033). On the Free plan, the workspace\'s custom field uses may be spent');
  assert.equal(((await refused('Assignees', ['Bia Reis'], new ClickupHttpError(400, 'ITEM_087'))) as Error).message, 'one of these people has no access to the task in ClickUp');
  assert.equal(((await refused('Priority', 'low', new ClickupHttpError(400, 'INPUT_007'))) as Error).message, 'ClickUp refused the change to "Priority" (HTTP 400, INPUT_007)');
  assert.ok((await refused('Priority', 'low', new SourceRateLimitError('2026-12-20T11:00:00.000Z'))) instanceof SourceRateLimitError);
});

test('refusals before any call: an unknown field, a value checkValue refuses, a tag with "/" (#1253)', async () => {
  const t = task('a', 1);
  const slashed = task('a', 1, { tags: [{ name: 'a/b' }] });
  const m = made({ 'GET /v2/task/a': [t, t, slashed], 'GET /v2/list/901': [LIST, LIST, LIST], 'GET /v2/team': [TEAMS, TEAMS, TEAMS], 'GET /v2/space/701/tag': [SPACE_TAGS, SPACE_TAGS, SPACE_TAGS] });
  await assert.rejects(m.fields.setField('a', 'Mood', 'x'), { message: '"Mood" is not a field of CU-a' });
  await assert.rejects(m.fields.setField('a', 'Priority', 'meh'), { message: '"Priority" takes one of its options' });
  await assert.rejects(m.fields.setField('a', 'Tags', ['api']), { message: 'the tag "a/b" cannot be changed through ClickUp\'s API' }); // removing the one the task has
  assert.ok(m.sent.every((s) => s.startsWith('GET ')));
});

test('a tag failing midway answers what the task reads now; a failed re-read says the value was saved (#1253)', async () => {
  const t = task('a', 1, { tags: [] });
  const partial = made({ ...reads(t), 'GET /v2/task/a': [t, task('a', 2, { tags: [{ name: 'api' }] })], 'POST /v2/task/a/tag/api': [{}], 'POST /v2/task/a/tag/web': [new ClickupHttpError(500)] });
  const err = await partial.fields.setField('a', 'Tags', ['api', 'web']).catch((e: unknown) => e);
  assert.ok(err instanceof PartialWriteError);
  assert.deepEqual(err.written.fields.find((f) => f.name === 'Tags')?.value, ['api']);
  const lost = made({ ...reads(t), 'GET /v2/task/a': [t, new Error('socket hang up')], 'PUT /v2/task/a': [{}] });
  await assert.rejects(lost.fields.setField('a', 'Priority', 'low'), { message: '"Priority" was saved, but the task could not be read again: socket hang up' });
});

test('members or tags refused leave the panel up and those fields read-only (#1253)', async () => {
  const m = made({ 'GET /v2/task/a': [task('a', 1)], 'GET /v2/list/901': [LIST], 'GET /v2/team': [new ClickupHttpError(403)], 'GET /v2/space/701/tag': [new ClickupHttpError(404)] });
  const fields = await m.fields.fieldsOf('a');
  assert.equal(fields.find((f) => f.name === 'Tags')?.readOnly, true);
  assert.equal(fields.find((f) => f.name === 'Assignees')?.readOnly, true);
});

test('a task found in another List after the write has that List\'s statuses (#1253)', async () => {
  const other = { id: '902', name: 'Other', statuses: [{ status: 'backlog', type: 'open', orderindex: 0 }] };
  const moved = task('a', 2, { list: { id: '902', name: 'Other' }, status: { status: 'backlog', type: 'open' } });
  const m = made({ ...reads(task('a', 1)), 'GET /v2/task/a': [task('a', 1), moved], 'PUT /v2/task/a': [{}], 'GET /v2/list/902': [other], 'GET /v2/team': [TEAMS, TEAMS], 'GET /v2/space/701/tag': [SPACE_TAGS, SPACE_TAGS] });
  const written = await m.fields.setField('a', 'Priority', 'low');
  assert.deepEqual(written.fields[0].options, ['backlog']);
  assert.ok(m.sent.includes('GET /v2/list/902'));
});

test('a task ClickUp no longer has is not on the source (#1253)', async () => {
  const m = made({ 'GET /v2/task/a': [new ClickupHttpError(404)] });
  await assert.rejects(m.fields.fieldsOf('a'), ItemNotOnSourceError);
});

test('a failed read of the user\'s timezone falls back to the machine\'s and keeps the panel up (#1253)', async () => {
  const m = made(reads(task('a', 1, { custom_fields: [POINTS] })), { now: 0 }, { timezone: async () => { throw new ClickupHttpError(503); } });
  const fields = await m.fields.fieldsOf('a', { fresh: true });
  assert.equal(fields.find((f) => f.name === 'Points')?.value, 3);
});

test('a tag named "." or ".." is never sent: its URL would collapse onto the task itself, so removing it is refused before any call (#1253)', async () => {
  const dotted = task('a', 1, { tags: [{ name: '..' }] });
  const m = made({ 'GET /v2/task/a': [dotted], 'GET /v2/list/901': [LIST], 'GET /v2/team': [TEAMS], 'GET /v2/space/701/tag': [{ tags: [{ name: '.' }, { name: 'api' }] }] });
  const fields = await m.fields.fieldsOf('a', { fresh: true });
  assert.deepEqual(fields.find((f) => f.name === 'Tags')?.options, ['api', '..']); // the task's own still shows; "." is not offered
  await assert.rejects(m.fields.setField('a', 'Tags', []), { message: 'the tag ".." cannot be changed through ClickUp\'s API' });
  assert.ok(m.sent.every((s) => s.startsWith('GET ')));
});
