import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLogger, LOG_FILE, type Logger } from '../src/log.js';
import { createServer } from '../src/server.js';
import { registerUiErrorRoutes, uiErrorLine } from '../src/server-ui-errors.js';
import type { UiError } from '../src/ui-errors.js';
import { fakeLog } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const AT = '2026-12-30T14:32:08.101Z';
const HOME = '/home/ana';
const token = (): string => `ghp_${randomBytes(18).toString('hex')}`; // built at runtime: no token in a fixture
const uiError = (over: Partial<UiError> = {}): UiError => ({
  title: 'the task is already running', description: '', window: 'main', origin: 'components/run-refusal-toast', at: AT,
  request: { path: '/tasks/local%3A2', status: 409 }, ...over,
});

async function routes(t: TestContext, log: Pick<Logger, 'record'>): Promise<(body: unknown) => Promise<[number, unknown]>> {
  const app = express();
  app.use(express.json());
  registerUiErrorRoutes(app, { log, platform: 'linux', userHome: HOME });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ui-errors`;
  return async (body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
}

test('POST /ui-errors writes one error line, the origin and the request before the text', async (t) => {
  const { log, lines } = fakeLog();
  const post = await routes(t, log);
  assert.deepEqual(await post(uiError()), [200, { ok: true }]);
  assert.deepEqual(lines, [
    `ERROR ui.error window=main from=components/run-refusal-toast request=/tasks/local%3A2 status=409 shown=${AT}: the task is already running`,
  ]);
});

test('without a request the line has neither request= nor status=; a description follows the title; no text at all says so', () => {
  const line = (over: Partial<UiError>): string => uiErrorLine(uiError({ request: undefined, window: 'detached', origin: 'app-setup', ...over }), 'linux', HOME);
  assert.equal(line({ title: 'lost' }), `ui.error window=detached from=app-setup shown=${AT}: lost`);
  assert.equal(line({ title: 'lost', description: 'why' }), `ui.error window=detached from=app-setup shown=${AT}: lost: why`);
  assert.equal(line({ title: '', description: 'why' }), `ui.error window=detached from=app-setup shown=${AT}: why`);
  assert.equal(line({ title: '' }), `ui.error window=detached from=app-setup shown=${AT}: (no text)`);
});

test('a token, a link and a home path in the text are masked on linux and on win32', () => {
  const linux = uiErrorLine(uiError({ title: `open '${HOME}/code/x.ts' with ${token()}, see https://example.com/a` }), 'linux', HOME);
  assert.ok(linux.endsWith(": open '<path>' with <token>, see <url>"), linux);
  const windowsHome = 'C:\\Users\\ana';
  const win32 = uiErrorLine(uiError({ title: `open '${windowsHome}\\code\\x.ts' with ${token()}, see https://example.com/a` }), 'win32', windowsHome);
  assert.ok(win32.endsWith(": open '<path>' with <token>, see <url>"), win32);
});

test('only the first line of each text is logged: a failed setup\'s output is on the lines below it', () => {
  const failed = 'step 2 of 3 `RUN ./setup.sh` failed: the command exited with code 1\nDATABASE_URL=postgres://app:hunter2@db/x';
  const line = uiErrorLine(uiError({ request: undefined, title: failed, description: 'why\r\nhunter2' }), 'linux', HOME);
  assert.match(line, /exited with code 1: why$/);
  assert.ok(!line.includes('hunter2'), line);
});

test('the request keeps two segments, with no query, no fragment and no token', () => {
  const requestOf = (path: string): string | undefined => / request=(\S*) /.exec(uiErrorLine(uiError({ request: { path, status: 500 } }), 'linux', HOME))?.[1];
  assert.equal(requestOf('/activities/a1/secret-file?q=secret#secret'), '/activities/a1');
  assert.equal(requestOf('/tasks?q=secret'), '/tasks');
  assert.equal(requestOf(`/tasks/${token()}`), '/tasks/<token>');
  assert.equal(requestOf(`/tasks/${'x'.repeat(300)}`)?.length, 120);
});

test('a malformed body is a 400 and writes nothing', async (t) => {
  const { log, lines } = fakeLog();
  const post = await routes(t, log);
  const bad: unknown[] = [
    [], {}, { ...uiError(), title: 1 }, { ...uiError(), description: undefined }, { ...uiError(), window: 'other' }, { ...uiError(), origin: 'a b' },
    { ...uiError(), origin: '' }, { ...uiError(), origin: 'x'.repeat(121) }, { ...uiError(), at: 'yesterday' }, { ...uiError(), at: '2026-12-30' }, { ...uiError(), at: 5 },
    { ...uiError(), request: null }, { ...uiError(), request: { path: 'tasks', status: 409 } }, { ...uiError(), request: { path: '/a b', status: 409 } },
    { ...uiError(), request: { path: '/tasks/a\u0000status=200', status: 409 } }, { ...uiError(), request: { path: '/tasks/\u202ea', status: 409 } },
    { ...uiError(), request: { path: '/tasks', status: 99 } }, { ...uiError(), request: { path: '/tasks', status: 600 } }, { ...uiError(), request: { path: '/tasks', status: '409' } },
  ];
  for (const body of bad) assert.deepEqual(await post(body), [400, { error: 'body must be a UI error' }], JSON.stringify(body));
  assert.deepEqual(lines, []);
});

test('in hive.log a text with line breaks is one line, and a very long one is cut after the origin, whatever the level', async (t) => {
  const home = await tempDir(t, 'ui-errors-');
  const post = await routes(t, createLogger(home, 'warn', { stderr: () => undefined }));
  await post(uiError({ description: 'first\u2028second' })); // a separator no first-line cut sees: the logger's own cleaning
  await post(uiError({ title: 'x'.repeat(5000) }));
  const lines = (await readFile(join(home, LOG_FILE), 'utf8')).trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], / ERROR ui\.error window=main .*: the task is already running: first second$/);
  assert.match(lines[1], / ERROR ui\.error window=main from=components\/run-refusal-toast /);
  assert.ok(lines[1].length < 1100, `${lines[1].length} characters`);
});

test('the daemon answers it in setup mode, and refuses it without x-hive-ui', async (t) => {
  const home = await tempDir(t, 'ui-errors-home-');
  const { log, lines } = fakeLog();
  const server = createServer({ home, log, secret: SECRET, credentialsEnv: { XDG_CONFIG_HOME: await tempDir(t, 'ui-errors-cfg-') } });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const post = (headers: Record<string, string>): Promise<Response> =>
    hiveFetch(`http://127.0.0.1:${port}/ui-errors`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(uiError()) });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ 'x-hive-ui': '1' })).status, 200);
  assert.equal(lines.filter((line) => line.startsWith('ERROR ui.error ')).length, 1);
});
