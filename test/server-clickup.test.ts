import { chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { clickupCredential, type ClickupCredential, credentialsPath, readCredentials, removeClickupCredential, updateClickupCredentials } from '../src/credentials.js';
import { createServer } from '../src/server.js';
import { CLICKUP_SAVE_MESSAGE, CLICKUP_TEAM_MESSAGE, registerClickupRoutes } from '../src/server-clickup.js';
import { fakeLog } from './fakes.js';
import { NO_POSIX_FAULTS } from './posix-only.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const TOKEN = 'fake-clickup-token-1';
const OLD = 'fake-clickup-token-0';
const OTHER = 'fake-clickup-token-2';
const USER = { id: 81000001, username: 'Ana Lima' };
const TEAMS = [{ id: '9002', name: 'Beta' }, { id: '9001', name: 'Acme' }];
const ANA: ClickupCredential = { token: OLD, userId: '81000001', name: 'Ana Lima', teamName: 'Acme' };
const BOB: ClickupCredential = { token: OTHER, userId: '81000002', name: 'Bob Reis', teamName: 'Gama' };

type Answer = (url: string, token: string) => Response | Promise<Response>;
interface Call { url: string; token: string }
interface Harness { base: string; env: NodeJS.ProcessEnv; lines: string[]; calls: Call[] }

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const refused = (): Response => json({ err: 'Token invalid', ECODE: 'OAUTH_025' }, 401);
const reaches = (teams: unknown = TEAMS, user: unknown = USER): Answer => (url) => (url.endsWith('/v2/user') ? json({ user }) : json({ teams }));

// The ClickUp routes alone on express, over a temp config home and a fake ClickUp whose calls land in `calls`
async function routes(t: TestContext, answer: Answer): Promise<Harness> {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'clickup-') };
  const { log, lines } = fakeLog();
  const calls: Call[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    const token = (init.headers as Record<string, string>).Authorization ?? '';
    calls.push({ url, token });
    return answer(url, token);
  }) as unknown as typeof fetch;
  const app = express();
  app.use(express.json());
  registerClickupRoutes(app, { log, env, fetch: fake });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => { server.once('listening', () => resolve()); });
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/settings/clickup/teams`, env, lines, calls };
}

const answered = async (res: Promise<Response>): Promise<[number, unknown]> => { const done = await res; return [done.status, await done.json()]; };
const connect = (h: Harness, body: unknown): Promise<[number, unknown]> =>
  answered(fetch(h.base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const list = (h: Harness): Promise<[number, unknown]> => answered(fetch(h.base));
const remove = (h: Harness, team: string): Promise<Response> => fetch(`${h.base}/${team}`, { method: 'DELETE' });
const seed = (h: Harness, teams: Record<string, ClickupCredential>): Promise<void> => updateClickupCredentials(() => teams, h.env);
const storedTeams = async (h: Harness): Promise<Record<string, ClickupCredential>> => (await readCredentials(h.env)).clickup ?? {};

test('a connect stores the token under every team it reaches, with the user\'s id and name and the team\'s name, and answers each connected (#1243)', async (t) => {
  const h = await routes(t, reaches());
  assert.deepEqual(await connect(h, { token: ` ${TOKEN}\n` }), [200, [
    { team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' },
    { team: '9002', teamName: 'Beta', name: 'Ana Lima', state: 'connected' },
  ]]);
  const entry = { token: TOKEN, userId: '81000001', name: 'Ana Lima' };
  assert.deepEqual(await storedTeams(h), { '9001': { ...entry, teamName: 'Acme' }, '9002': { ...entry, teamName: 'Beta' } });
  assert.deepEqual(h.calls.map((c) => c.token), [TOKEN, TOKEN], 'the candidate token, trimmed');
  assert.ok(h.lines.includes('INFO clickup workspaces connected: 9001, 9002'), h.lines.join('\n'));
});

test('a user with no username and a team with a blank name are named by their ids (#1243)', async (t) => {
  for (const username of [undefined, null, ' ']) {
    const h = await routes(t, reaches([{ id: '9001', name: ' ' }], { id: '81000001', username }));
    assert.deepEqual(await connect(h, { token: TOKEN }), [200, [{ team: '9001', teamName: '9001', name: '81000001', state: 'connected' }]]);
  }
});

test('a refused token stores nothing; a malformed one is refused with no call (#1243)', async (t) => {
  const h = await routes(t, refused);
  assert.deepEqual(await connect(h, { token: TOKEN }), [400, { error: 'refused' }]);
  assert.equal(h.calls.length, 2);
  for (const token of ['', '  ', 'fake token', 'fake-tökén', 42, undefined]) assert.deepEqual(await connect(h, { token }), [400, { error: 'refused' }], String(token));
  assert.equal(h.calls.length, 2, 'no call for a malformed token');
  assert.deepEqual(await readCredentials(h.env), {});
});

test('one call refused and the other failed is refused, whichever of the two it is (#1243)', async (t) => {
  for (const path of ['/v2/user', '/v2/team']) {
    const h = await routes(t, (url) => (url.endsWith(path) ? refused() : json({}, 500)));
    assert.deepEqual(await connect(h, { token: TOKEN }), [400, { error: 'refused' }], path);
  }
});

test('a token that reaches no team answers no-team and stores nothing (#1243)', async (t) => {
  const h = await routes(t, reaches([]));
  assert.deepEqual(await connect(h, { token: TOKEN }), [400, { error: 'no-team' }]);
  assert.deepEqual(await readCredentials(h.env), {});
});

test('a 429, a 500, OAUTH_027, a network failure or a malformed body answers unreachable and stores nothing (#1243)', async (t) => {
  const cases: [string, Answer][] = [
    ['429', () => json({}, 429)],
    ['500', () => json({}, 500)],
    ['OAUTH_027', () => json({ ECODE: 'OAUTH_027' }, 401)],
    ['network', () => { throw new TypeError('fetch failed'); }],
    ['no user', reaches(TEAMS, null)],
    ['a user id that is no id', reaches(TEAMS, { id: 'me', username: 'Ana' })],
    ['a fractional user id', reaches(TEAMS, { id: 1.5, username: 'Ana' })],
    ['teams that are no array', reaches({ '9001': 'Acme' })],
    ['a team id that is no id', reaches([...TEAMS, { id: '__proto__', name: 'x' }])],
    ['a team with no name', reaches([...TEAMS, { id: '9003' }])],
  ];
  for (const [label, answer] of cases) {
    const h = await routes(t, answer);
    assert.deepEqual(await connect(h, { token: TOKEN }), [400, { error: 'unreachable' }], label);
    assert.deepEqual(await readCredentials(h.env), {}, label);
  }
});

test('a reconnect replaces its team and the same user\'s other stored teams, adds none and leaves another user\'s (#1243)', async (t) => {
  const h = await routes(t, reaches([...TEAMS, { id: '9003', name: 'Gama' }, { id: '9004', name: 'Delta' }]));
  const lost = { ...ANA, teamName: 'Lost' };
  await seed(h, { '9001': ANA, '9002': { ...ANA, teamName: 'Beta' }, '9003': BOB, '9005': lost });
  assert.deepEqual(await connect(h, { token: TOKEN, team: '9001' }), [200, [
    { team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' },
    { team: '9002', teamName: 'Beta', name: 'Ana Lima', state: 'connected' },
  ]]);
  const fresh = { ...ANA, token: TOKEN };
  assert.deepEqual(await storedTeams(h), { '9001': fresh, '9002': { ...fresh, teamName: 'Beta' }, '9003': BOB, '9005': lost }, '9004 was never stored; the token does not reach 9005');
});

test('a reconnect with another user\'s token moves only that row to the new user (#1243)', async (t) => {
  const h = await routes(t, reaches(TEAMS, { id: 81000002, username: 'Bob Reis' }));
  await seed(h, { '9001': ANA, '9002': { ...ANA, teamName: 'Beta' } });
  assert.equal((await connect(h, { token: TOKEN, team: '9001' }))[0], 200);
  assert.deepEqual(await storedTeams(h), { '9001': { token: TOKEN, userId: '81000002', name: 'Bob Reis', teamName: 'Acme' }, '9002': { ...ANA, teamName: 'Beta' } });
});

test('a reconnect that is refused, or whose token does not reach the team, keeps the stored login (#1243)', async (t) => {
  const cases: [Answer, string][] = [[refused, 'refused'], [reaches([{ id: '9002', name: 'Beta' }]), 'no-team']];
  for (const [answer, error] of cases) {
    const h = await routes(t, answer);
    await seed(h, { '9001': ANA });
    assert.deepEqual(await connect(h, { token: TOKEN, team: '9001' }), [400, { error }]);
    assert.deepEqual(await storedTeams(h), { '9001': ANA });
    assert.ok(h.lines.includes(`WARN clickup connect refused (9001): ${error}`), h.lines.join('\n'));
  }
});

test('a team that is no id answers 400 with its text, before any call (#1243)', async (t) => {
  const h = await routes(t, reaches());
  for (const team of ['', 'acme', '9001/x', 9001, null]) assert.deepEqual(await connect(h, { token: TOKEN, team }), [400, { error: CLICKUP_TEAM_MESSAGE }], String(team));
  assert.equal(h.calls.length, 0);
});

test('a token that cannot be written answers 500 and stores no team (#1243)', async (t) => {
  const h = await routes(t, reaches());
  await mkdir(credentialsPath(h.env), { recursive: true }); // the rename onto a directory fails
  assert.deepEqual(await connect(h, { token: TOKEN }), [500, { error: CLICKUP_SAVE_MESSAGE }]);
  assert.ok(h.lines.some((l) => l.startsWith('ERROR clickup workspaces not saved: ')), h.lines.join('\n'));
  assert.ok(!h.lines.some((l) => l.includes(TOKEN)));
});

test('the listing answers every stored team by name, with one call per token, and one token\'s failure is only its own teams\' (#1243)', async (t) => {
  const h = await routes(t, (_url, token) => (token === OTHER ? refused() : json({ teams: TEAMS })));
  assert.deepEqual(await list(h), [200, []], 'nothing stored, nothing listed');
  assert.equal(h.calls.length, 0);
  await seed(h, { '9001': ANA, '9002': { ...ANA, teamName: 'Beta' }, '9003': BOB, '9005': { ...ANA, teamName: 'Lost' } });
  assert.deepEqual(await list(h), [200, [
    { team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' },
    { team: '9002', teamName: 'Beta', name: 'Ana Lima', state: 'connected' },
    { team: '9003', teamName: 'Gama', name: 'Bob Reis', state: 'refused' },
    { team: '9005', teamName: 'Lost', name: 'Ana Lima', state: 'no-access' },
  ]]);
  assert.deepEqual(h.calls.map((c) => c.token).sort(), [OLD, OTHER], 'one call per distinct token');
  assert.ok(h.calls.every((c) => c.url.endsWith('/v2/team')));
  assert.equal(Object.keys(await storedTeams(h)).length, 4, 'every credential stays');
});

test('teams of one name are ordered by id (#1243)', async (t) => {
  const h = await routes(t, () => json({}, 500));
  await seed(h, { '9002': ANA, '9001': ANA });
  assert.deepEqual(((await list(h))[1] as { team: string }[]).map((s) => s.team), ['9001', '9002']);
});

test('a 429, OAUTH_027 and a malformed body list the team as unreachable, with its stored name and credential (#1243)', async (t) => {
  for (const answer of [() => json({}, 429), () => json({ ECODE: 'OAUTH_027' }, 401), () => json({ teams: [{ id: 9001 }] })] as Answer[]) {
    const h = await routes(t, answer);
    await seed(h, { '9001': ANA });
    assert.deepEqual(await list(h), [200, [{ team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'unreachable' }]]);
    assert.deepEqual(await storedTeams(h), { '9001': ANA });
  }
});

test('a renamed team shows its new name and stores it (#1243)', async (t) => {
  const h = await routes(t, reaches([{ id: '9001', name: 'Acme Labs' }]));
  await seed(h, { '9001': ANA });
  assert.deepEqual(await list(h), [200, [{ team: '9001', teamName: 'Acme Labs', name: 'Ana Lima', state: 'connected' }]]);
  assert.deepEqual(await clickupCredential('9001', h.env), { ...ANA, teamName: 'Acme Labs' });
});

test('a team reconnected or removed while the listing waits is not touched by the new name (#1243)', async (t) => {
  const newer = { ...BOB, teamName: 'Acme' };
  const h: Harness = await routes(t, async () => {
    await updateClickupCredentials((stored) => ({ ...stored, '9001': newer }), h.env);
    await removeClickupCredential('9002', h.env);
    return json({ teams: [{ id: '9001', name: 'New A' }, { id: '9002', name: 'New B' }] });
  });
  await seed(h, { '9001': ANA, '9002': ANA });
  assert.equal((await list(h))[0], 200);
  assert.deepEqual(await storedTeams(h), { '9001': newer });
});

test('a new name that cannot be stored is logged, and the listing still answers it (#1243)', { skip: NO_POSIX_FAULTS }, async (t) => {
  const h = await routes(t, reaches([{ id: '9001', name: 'Acme Labs' }]));
  await seed(h, { '9001': ANA });
  const dir = dirname(credentialsPath(h.env));
  await chmod(dir, 0o500); // the file still reads, the temp file beside it cannot be made
  t.after(() => chmod(dir, 0o700));
  assert.deepEqual(await list(h), [200, [{ team: '9001', teamName: 'Acme Labs', name: 'Ana Lima', state: 'connected' }]]);
  assert.ok(h.lines.some((l) => l.startsWith('ERROR clickup workspace names not renewed (9001): ')), h.lines.join('\n'));
});

test('disconnect removes only that team; one that is not stored is a 204 too (#1243)', async (t) => {
  const h = await routes(t, reaches());
  await seed(h, { '9001': ANA, '9002': { ...ANA, teamName: 'Beta' } });
  assert.equal((await remove(h, '9001')).status, 204);
  assert.deepEqual(await storedTeams(h), { '9002': { ...ANA, teamName: 'Beta' } });
  assert.equal((await remove(h, '9001')).status, 204);
  assert.equal((await remove(h, 'acme')).status, 204);
  assert.deepEqual(h.lines.filter((l) => l.includes('acme')), [], 'what is no id is never logged');
});

test('no answer and no log line holds the token, and no log line a name (#1243)', async (t) => {
  for (const answer of [reaches(), refused, () => json({ secret: TOKEN }, 500), () => json({ teams: TOKEN })] as Answer[]) {
    const h = await routes(t, answer);
    const bodies = [JSON.stringify(await connect(h, { token: TOKEN }))];
    await seed(h, { '9001': { ...ANA, token: TOKEN } });
    bodies.push(JSON.stringify(await list(h)), await (await remove(h, '9001')).text());
    for (const text of [...bodies, ...h.lines]) assert.ok(!text.includes(TOKEN), text);
    for (const line of h.lines) assert.ok(!/Ana Lima|Acme|Beta/.test(line), line);
  }
});

test('in setup mode the daemon answers GET /settings/clickup/teams, and a DELETE needs x-hive-ui (#1243)', async (t) => {
  const home = await tempDir(t, 'clickup-home-');
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'clickup-cfg-') };
  const { log } = fakeLog();
  const server = createServer({ home, log, secret: SECRET, credentialsEnv: env });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${port}/settings/clickup/teams`;
  await updateClickupCredentials(() => ({ '9001': ANA }), env);
  assert.equal((await hiveFetch(`${url}/9001`, { method: 'DELETE' })).status, 403);
  assert.ok(await clickupCredential('9001', env), 'refused by the gate, nothing removed');
  assert.equal((await hiveFetch(`${url}/9001`, { method: 'DELETE', headers: { 'x-hive-ui': '1' } })).status, 204);
  const res = await hiveFetch(url); // nothing stored any more, so no call leaves for a real ClickUp
  assert.deepEqual([res.status, await res.json()], [200, []]);
});
