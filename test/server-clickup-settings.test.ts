import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { updateClickupCredentials } from '../src/credentials.js';
import { createServer } from '../src/server.js';
import { clickupColumns, clickupFilterOptions, registerClickupSettingsRoutes } from '../src/server-clickup-settings.js';
import { fakeLog } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const TEAM = '9001';
const TOKEN = 'fake-clickup-token-1248';
const API = '/api';

type Answer = (path: string) => Response;
interface Harness { base: string; lines: string[]; calls: string[] }

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
// Each path answers its body every time it is asked; any other is a 404
const bodies = (answers: Record<string, unknown>): Answer => (path) => (Object.hasOwn(answers, path) ? json(answers[path]) : json({ ECODE: 'NONE_001' }, 404));

// The routes alone on express, over a temp config home holding one team's credential (unless `connected` is false) and a fake ClickUp
async function routes(t: TestContext, answer: Answer, connected = true): Promise<Harness> {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'clickup-settings-') };
  if (connected) await updateClickupCredentials(() => ({ [TEAM]: { token: TOKEN, userId: '81000001', name: 'Ana Lima', teamName: 'Acme' } }), env);
  const { log, lines } = fakeLog();
  const calls: string[] = [];
  const fake = (async (raw: string) => {
    const path = new URL(raw).pathname.slice(API.length);
    calls.push(path);
    return answer(path);
  }) as unknown as typeof fetch;
  const deps = { log, env, fetch: fake };
  const app = express();
  registerClickupSettingsRoutes(app, deps);
  app.get('/settings/source-columns', (req, res) => clickupColumns(req, res, deps));
  app.get('/settings/filter-options', (req, res) => clickupFilterOptions(req, res, deps));
  const server = app.listen(0, '127.0.0.1'); // a wildcard bind can share its port with another test's 127.0.0.1 server on macOS
  await once(server, 'listening');
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lines, calls };
}
const get = async (h: Harness, path: string): Promise<[number, unknown]> => { const res = await fetch(`${h.base}${path}`); return [res.status, await res.json()]; };

const SPACES = `/settings/clickup/spaces?team=${TEAM}`;
const TREE = `/settings/clickup/tree?team=${TEAM}&space=701`;
const columns = (scope: string, team = TEAM): string => `/settings/source-columns?type=clickup&team=${team}&scope=${encodeURIComponent(scope)}`;
const options = (scope: string, team = TEAM): string => `/settings/filter-options?type=clickup&team=${team}&scope=${encodeURIComponent(scope)}`;
const ALL = [SPACES, TREE, columns('space:701'), options('space:701')];

const status = (name: string, type: string) => ({ status: name, type, orderindex: 0 });
const list = (id: string, statuses?: unknown[]) => ({ id, name: `List ${id}`, override_statuses: false, ...(statuses === undefined ? {} : { statuses }) });
const CLICKUP = {
  [`/v2/team/${TEAM}/space`]: { spaces: [{ id: '701', name: 'Product' }] },
  '/v2/space/701': { id: '701', name: 'Product', statuses: [status('to do', 'open')] },
  '/v2/space/701/folder': { folders: [
    { id: '802', name: 'Sub', parent_folder: '801', lists: [list('3', [status('Review', 'custom')])] },
    { id: '801', name: 'Web', lists: [list('1', [status('review', 'done'), status('complete', 'closed')])] },
  ] },
  '/v2/space/701/list': { lists: [list('4')] },
  '/v2/folder/801': { id: '801', name: 'Web', space: { id: '701' }, statuses: [] },
  '/v2/list/4': { id: '4', name: 'List 4', space: { id: '701' }, folder: { id: '9', name: 'hidden', hidden: true }, statuses: [status('to do', 'open')] },
  '/v2/list/4/field': { fields: [{ id: 'f1', name: 'Size', type: 'drop_down', type_config: { options: [{ id: 'o1', name: 'S' }] } }] },
  '/v2/space/701/tag': { tags: [{ name: 'api' }] },
  '/v2/team': { teams: [{ id: TEAM, members: [{ user: { id: 7, username: 'Ana Lima' } }] }] },
};

test('the picker answers the Spaces, then every Folder and List of one, each with its name and path (#1248)', async (t) => {
  const h = await routes(t, bodies(CLICKUP));
  assert.deepEqual(await get(h, SPACES), [200, [{ name: 'Product', path: { space: '701', folders: [] } }]]);
  assert.deepEqual(await get(h, TREE), [200, [
    { name: 'Sub', path: { space: '701', folders: ['801', '802'] } }, { name: 'List 3', path: { space: '701', folders: ['801', '802'], list: '3' } },
    { name: 'Web', path: { space: '701', folders: ['801'] } }, { name: 'List 1', path: { space: '701', folders: ['801'], list: '1' } },
    { name: 'List 4', path: { space: '701', folders: [], list: '4' } },
  ]]);
});

test('source-columns answers each kind of scope\'s statuses with their types, the first List\'s type for a name two Lists share (#1248)', async (t) => {
  const h = await routes(t, bodies(CLICKUP));
  const [open, review, closed] = [{ name: 'to do', type: 'open' }, { name: 'Review', type: 'custom' }, { name: 'complete', type: 'closed' }];
  assert.deepEqual(await get(h, columns('space:701')), [200, [open, review, closed]]);
  assert.deepEqual(await get(h, columns('folder:801')), [200, [review, closed]]);
  assert.deepEqual(await get(h, columns('list:4')), [200, [open]]);
});

test('filter-options answers @me first, the members, the Space\'s tags and the scope\'s fields (#1248)', async (t) => {
  const h = await routes(t, bodies(CLICKUP));
  assert.deepEqual(await get(h, options('list:4')), [200, {
    assignees: ['@me', 'Ana Lima'], labels: ['api'], milestones: [], repositories: [],
    projectFields: [{ name: 'List', options: ['List 4'] }, { name: 'Folder', options: [] }, { name: 'Priority', options: ['urgent', 'high', 'normal', 'low'] }, { name: 'Size', options: ['S'] }],
  }]);
  assert.deepEqual(h.lines, []);
});

test('a scope of more than 30 Lists answers fieldsIncomplete, and the log names the scope (#1248)', async (t) => {
  const h = await routes(t, bodies({
    ...CLICKUP, '/v2/space/701/list': { lists: Array.from({ length: 31 }, (_, i) => list(String(i + 10))) }, [`/v2/team/${TEAM}/task`]: { tasks: [], last_page: true },
  }));
  const [code, body] = await get(h, options('space:701'));
  assert.deepEqual([code, (body as { fieldsIncomplete?: boolean }).fieldsIncomplete], [200, true]);
  assert.ok(h.lines.some((l) => l.includes(`clickup settings ${TEAM}: space:701 `)), h.lines.join('\n'));
});

test('a team with no credential answers 409 with no fetch, and a refused token 409 (#1248)', async (t) => {
  const none = await routes(t, bodies(CLICKUP), false);
  for (const path of ALL) assert.deepEqual(await get(none, path), [409, { error: 'not-connected' }], path);
  assert.deepEqual(none.calls, []);
  const refused = await routes(t, () => json({ ECODE: 'OAUTH_025' }, 401));
  for (const path of ALL) assert.deepEqual(await get(refused, path), [409, { error: 'not-connected' }], path);
});

test('a rate limit answers 429 with the time ClickUp gave (#1248)', async (t) => {
  const reset = Math.floor(Date.now() / 1000) + 120;
  const resetsAt = new Date(reset * 1000).toISOString();
  const h = await routes(t, () => new Response('{}', { status: 429, headers: { 'x-ratelimit-reset': String(reset) } }));
  for (const path of ALL) assert.deepEqual(await get(h, path), [429, { error: `rate limited until ${resetsAt}`, resetsAt }], path);
});

test('a ClickUp failure or an unexpected body answers 502, never 500, and the log holds the team and not the token (#1248)', async (t) => {
  const failing = await routes(t, () => json({ err: TOKEN }, 500));
  for (const path of ALL) assert.deepEqual(await get(failing, path), [502, { error: 'clickup api: HTTP 500' }], path);
  assert.ok(failing.lines.some((l) => l.startsWith(`WARN clickup settings ${TEAM}: `)), failing.lines.join('\n'));
  assert.ok(!failing.lines.some((l) => l.includes(TOKEN)));
  const odd = await routes(t, () => json('nope'));
  for (const path of ALL) assert.equal((await get(odd, path))[0], 502, path);
});

test('a lost scope and one out of reach answer 502 in the adapter\'s words (#1248)', async (t) => {
  const lost = { id: '901', name: 'Sprint', space: { id: '701' }, statuses: [] };
  const known = bodies({ '/v2/list/901': { ...lost, deleted: true }, '/v2/list/902': { ...lost, archived: true } });
  const h = await routes(t, (path) => (path.startsWith('/v2/list/') ? known(path) : json({ ECODE: 'OAUTH_027' }, 401)));
  for (const route of [columns, options]) {
    assert.deepEqual(await get(h, route('list:901')), [502, { error: 'ClickUp list 901 is deleted' }]);
    assert.deepEqual(await get(h, route('list:902')), [502, { error: 'ClickUp list 902 is archived' }]);
    assert.deepEqual(await get(h, route('folder:801')), [502, { error: 'ClickUp folder 801 cannot be reached: it does not exist, or the connected user has no access to it' }]);
  }
});

test('a missing, malformed or repeated parameter answers 400 naming it, and no fetch leaves (#1248)', async (t) => {
  const h = await routes(t, bodies(CLICKUP));
  const badTeam = [
    '/settings/clickup/spaces', '/settings/clickup/spaces?team=', '/settings/clickup/spaces?team=acme', `${SPACES}&team=9002`, '/settings/clickup/tree?team=9%2F1&space=701',
    columns('space:701', 'acme'), options('space:701', '__proto__'),
  ];
  for (const path of badTeam) assert.deepEqual(await get(h, path), [400, { error: 'invalid-team' }], path);
  const badSpace = [`/settings/clickup/tree?team=${TEAM}`, `/settings/clickup/tree?team=${TEAM}&space=..%2Fuser`, `${TREE}&space=702`];
  for (const path of badSpace) assert.deepEqual(await get(h, path), [400, { error: 'invalid-space' }], path);
  for (const route of [columns, options]) {
    for (const bad of ['', 'space', 'space:', 'task:1', 'list:9/1']) assert.deepEqual(await get(h, route(bad)), [400, { error: 'invalid-scope' }], bad);
    assert.deepEqual(await get(h, `${route('space:701')}&scope=space:702`), [400, { error: 'invalid-scope' }]);
  }
  assert.deepEqual(h.calls, []);
});

test('in setup mode the daemon answers every ClickUp settings route, 409 with no stored credential (#1248)', async (t) => {
  const home = await tempDir(t, 'clickup-settings-home-');
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'clickup-settings-cfg-') };
  const server = createServer({ home, log: fakeLog().log, secret: SECRET, credentialsEnv: env });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  for (const path of ALL) { // no credential, so no call leaves for the real ClickUp
    const res = await hiveFetch(`http://127.0.0.1:${port}${path}`);
    assert.deepEqual([res.status, await res.json()], [409, { error: 'not-connected' }], path);
  }
});
