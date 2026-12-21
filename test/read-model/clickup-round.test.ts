import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ReadModel, SyncKind } from '../../src/read-model/db.js';
import { CLICKUP_PASS_EVERY_MS, clickupRoundSources, syncClickup, type ClickupRoundDeps, type ClickupRoundSource } from '../../src/read-model/clickup-round.js';
import { SourceNotConnectedError, SourceRateLimitError } from '../../src/source-errors.js';
import type { ClickupCall } from '../../src/sources/clickup-queries.js';
import { CLICKUP_ENTRY, GITHUB_ENTRY } from '../fakes.js';
import { fakeClickup, page, task, TASKS, TEAM } from '../sources/clickup-fakes.js';
import { tempModel } from './fixtures.js';

const START = Date.parse('2026-12-02T10:00:00.000Z');
const MINUTE_MS = 60_000;
const SOURCE = `clickup:${TEAM}:7`;
const CRED = { token: 't', userId: '7', name: 'Ana', teamName: 'Acme' };
const LIST_PATH = '/v2/list/901';
const LIST = { id: '901', name: 'Sprint', deleted: false, archived: false, space: { id: '701' }, statuses: [{ status: 'to do', type: 'open', orderindex: 0 }] };
const SPRINT: ClickupRoundSource = { name: 'sprint', team: TEAM, scope: { space: '701', folders: ['801'], list: '901' } };
const TWIN: ClickupRoundSource = { ...SPRINT, name: 'twin' };
const OTHER_LIST: ClickupRoundSource = { name: 'other', team: TEAM, scope: { space: '701', folders: ['801'], list: '902' } };
const ELSEWHERE: ClickupRoundSource = { name: 'far', team: '9002', scope: { space: '701', folders: [], list: '903' } };
const WHERE = `clickup:${TEAM}/list:901`;

interface Round { deps: ClickupRoundDeps; notified: [string, SyncKind[]][]; reported: [string, string][]; errors: string[]; debugs: string[]; at(minutes: number): void }

function roundOn(db: ReadModel, call: (team: string) => ClickupCall, extra: Partial<ClickupRoundDeps> = {}): Round {
  let clock = START;
  const notified: [string, SyncKind[]][] = [];
  const reported: [string, string][] = [];
  const errors: string[] = [];
  const debugs: string[] = [];
  const deps: ClickupRoundDeps = {
    db, call, credential: async (team) => (team === TEAM ? CRED : undefined),
    reportRetry: async (source, until) => { reported.push([source, until]); },
    notify: (repository, kinds) => { notified.push([repository, kinds]); },
    log: { debug: (line: string): void => { debugs.push(line); }, error: (line: string): void => { errors.push(line); } },
    now: () => new Date(clock), isStopped: () => false, ...extra,
  };
  return { deps, notified, reported, errors, debugs, at: (minutes) => { clock = START + minutes * MINUTE_MS; } };
}

const first = (id = 'a') => ({ [LIST_PATH]: [LIST], [TASKS]: [page([task(id, 5)])] });
const quiet = { [TASKS]: [page([]), page([])] }; // the changed read and the archived one
const stamped = (db: ReadModel) => db.scope(SOURCE, 'list:901', 'pass')?.syncedAt;

test('the round reads each clickup member of the config with its wait, and no other type (#1251)', () => {
  const until = '2026-12-02T11:00:00.000Z';
  assert.deepEqual(clickupRoundSources([GITHUB_ENTRY, CLICKUP_ENTRY], { sprint: { backoffUntil: until } }),
    [{ name: 'sprint', team: '9001', scope: CLICKUP_ENTRY.scope, backoffUntil: until }]);
  assert.deepEqual(clickupRoundSources([CLICKUP_ENTRY], {}), [{ name: 'sprint', team: '9001', scope: CLICKUP_ENTRY.scope }]);
});

test('a first round passes the scope under the account key, notifies once, and stamps the pass in the model (#1251)', async (t) => {
  const db = await tempModel(t);
  const round = roundOn(db, () => fakeClickup(first()).call);
  await syncClickup(round.deps, [SPRINT]);
  assert.deepEqual(db.items.listing(SOURCE, 'list:901'), ['a']);
  assert.deepEqual(round.notified, [[WHERE, ['items']]]);
  assert.equal(stamped(db), new Date(START).toISOString());
  assert.deepEqual(round.errors, []);
});

test('between passes a round only reads what changed, and an unchanged answer notifies nothing (#1251)', async (t) => {
  const db = await tempModel(t);
  await syncClickup(roundOn(db, () => fakeClickup(first()).call).deps, [SPRINT]);
  const fake = fakeClickup(quiet);
  const round = roundOn(db, () => fake.call); // a new round object, as after a restart: the stamp is the model's
  round.at(1);
  await syncClickup(round.deps, [SPRINT]);
  assert.equal(fake.paths.filter((p) => p.startsWith(LIST_PATH)).length, 0, 'no pass');
  assert.equal(fake.paths.length, 2);
  assert.deepEqual(round.notified, []);
  assert.deepEqual(round.errors, []);
});

test('once the pass spacing has gone the round passes again and stamps it; a pass that changed nothing notifies nothing (#1251)', async (t) => {
  const db = await tempModel(t);
  await syncClickup(roundOn(db, () => fakeClickup(first()).call).deps, [SPRINT]);
  const fake = fakeClickup({ ...quiet, [LIST_PATH]: [LIST], [TASKS]: [page([]), page([]), page([task('a', 5)])] });
  const round = roundOn(db, () => fake.call);
  round.at(CLICKUP_PASS_EVERY_MS / MINUTE_MS);
  await syncClickup(round.deps, [SPRINT]);
  assert.equal(fake.paths.filter((p) => p.startsWith(LIST_PATH)).length, 1);
  assert.equal(stamped(db), new Date(START + CLICKUP_PASS_EVERY_MS).toISOString());
  assert.deepEqual(round.notified, []);
  assert.deepEqual(round.errors, []);
});

test('an empty scope gets no cursor, so the stamp alone spaces its passes: none between them, one once they are due (#1251)', async (t) => {
  const db = await tempModel(t);
  await syncClickup(roundOn(db, () => fakeClickup({ [LIST_PATH]: [LIST], [TASKS]: [page([])] }).call).deps, [SPRINT]);
  assert.equal(db.items.cursor(SOURCE, 'list:901'), null);
  const idle = fakeClickup({});
  const between = roundOn(db, () => idle.call);
  between.at(1);
  await syncClickup(between.deps, [SPRINT]);
  assert.deepEqual(idle.paths, [], 'no pass before it is due');
  const due = fakeClickup({ [LIST_PATH]: [LIST], [TASKS]: [page([])] });
  const later = roundOn(db, () => due.call);
  later.at(CLICKUP_PASS_EVERY_MS / MINUTE_MS);
  await syncClickup(later.deps, [SPRINT]);
  assert.equal(due.paths.filter((p) => p === LIST_PATH).length, 1);
  assert.equal(stamped(db), new Date(START + CLICKUP_PASS_EVERY_MS).toISOString());
  assert.deepEqual(later.errors, []);
});

test('two sources over one team and scope make one sync; another scope gets its own (#1251)', async (t) => {
  const db = await tempModel(t);
  const fake = fakeClickup({ [LIST_PATH]: [LIST], '/v2/list/902': [{ ...LIST, id: '902' }], [TASKS]: [page([task('a', 5)]), page([])] });
  const round = roundOn(db, () => fake.call);
  await syncClickup(round.deps, [SPRINT, TWIN, OTHER_LIST]);
  assert.equal(fake.paths.filter((p) => p === LIST_PATH).length, 1);
  assert.equal(fake.paths.filter((p) => p === '/v2/list/902').length, 1);
});

test('a 429 reports the retry for every source of the team, the other team goes on, and nothing is thrown (#1251)', async (t) => {
  const db = await tempModel(t);
  const until = '2026-12-02T11:00:00.000Z';
  const limited = (): never => { throw new SourceRateLimitError(until); };
  const far = fakeClickup({ '/v2/list/903': [{ ...LIST, id: '903' }], [TASKS.replace(TEAM, '9002')]: [page([])] });
  const round = roundOn(db, (team) => (team === TEAM ? fakeClickup({ [LIST_PATH]: [limited] }).call : far.call), { credential: async () => CRED });
  await syncClickup(round.deps, [SPRINT, TWIN, OTHER_LIST, ELSEWHERE]);
  assert.deepEqual(round.reported.sort(), [['other', until], ['sprint', until], ['twin', until]]);
  assert.ok(far.paths.length > 0, 'the other team was read');
  assert.deepEqual(round.errors, []);
});

test('a failed report is logged and the round goes on (#1251)', async (t) => {
  const db = await tempModel(t);
  const limited = (): never => { throw new SourceRateLimitError('2026-12-02T11:00:00.000Z'); };
  const round = roundOn(db, () => fakeClickup({ [LIST_PATH]: [limited] }).call, { reportRetry: async () => { throw new Error('disk'); } });
  await syncClickup(round.deps, [SPRINT]);
  assert.equal(round.errors.length, 1);
  assert.match(round.errors[0], /sprint.*disk/);
});

test('a team waits while any of its sources waits out a rate limit; the others are read (#1251)', async (t) => {
  const db = await tempModel(t);
  const waiting = { ...OTHER_LIST, backoffUntil: new Date(START + MINUTE_MS).toISOString() };
  const fake = fakeClickup({});
  const far = fakeClickup({ '/v2/list/903': [{ ...LIST, id: '903' }], [TASKS.replace(TEAM, '9002')]: [page([])] });
  const round = roundOn(db, (team) => (team === TEAM ? fake.call : far.call), { credential: async () => CRED });
  await syncClickup(round.deps, [SPRINT, waiting, ELSEWHERE]);
  assert.deepEqual(fake.paths, []);
  assert.ok(far.paths.length > 0);
});

test('an unconnected team, by no login or a refused one, is one debug line each: no report, no error, no throw (#1251)', async (t) => {
  const db = await tempModel(t);
  const fake = fakeClickup({});
  const none = roundOn(db, () => fake.call, { credential: async () => undefined });
  await syncClickup(none.deps, [SPRINT]);
  assert.equal(none.debugs.length, 1);
  const refused = (): never => { throw new SourceNotConnectedError(`clickup:${TEAM}`); };
  const out = roundOn(db, () => fakeClickup({ [LIST_PATH]: [refused] }).call);
  await syncClickup(out.deps, [SPRINT]);
  assert.equal(out.debugs.length, 1);
  for (const r of [none, out]) assert.deepEqual([r.errors, r.reported, fake.paths], [[], [], []]);
});

test('another error is one error line and the round goes on to the next group (#1251)', async (t) => {
  const db = await tempModel(t);
  const fake = fakeClickup({ [LIST_PATH]: [new Error('boom')], '/v2/list/902': [{ ...LIST, id: '902' }], [TASKS]: [page([])] });
  const round = roundOn(db, () => fake.call);
  await syncClickup(round.deps, [SPRINT, OTHER_LIST]);
  assert.equal(round.errors.length, 1);
  assert.match(round.errors[0], /boom/);
  assert.ok(fake.paths.includes('/v2/list/902'));
});

test('a stopped loop reads no group (#1251)', async (t) => {
  const db = await tempModel(t);
  const fake = fakeClickup({});
  await syncClickup(roundOn(db, () => fake.call, { isStopped: () => true }).deps, [SPRINT]);
  assert.deepEqual(fake.paths, []);
});
