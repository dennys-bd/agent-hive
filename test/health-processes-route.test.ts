import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProcessesSnapshot } from '../src/health/types.js';
import type { Machine } from '../src/machine.js';
import { createServer } from '../src/server.js';
import { fakeMachine, fakeWsl, wslMachines } from './fake-machine.js';
import { fakeLog, tempHive, withToplevel } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { send, settingsBody } from './review-server.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// The daemon has the lane's own platform (#981)
const NO_ORPHANS = { processes: [], isPartial: process.platform === 'win32' };

// Each daemon here is in setup mode, as in health-route.test.ts: it has no activity, and the route answers all the same

test('GET /health/processes answers with no thread: no time and no activity; and 403 without the secret (#978)', async (t) => {
  const server = createServer({ home: await tempDir(t, 'health-'), log: fakeLog().log, secret: SECRET });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const res = await hiveFetch(`http://127.0.0.1:${port}/health/processes`);
  assert.deepEqual([res.status, await res.json()], [200, { activities: [], orphans: NO_ORPHANS }]);
  const stranger = await fetch(`http://127.0.0.1:${port}/health/processes`);
  await stranger.body?.cancel();
  assert.equal(stranger.status, 403);
});

test('GET /health/processes waits for the thread\'s table and answers it (#978)', async (t) => {
  const worker = new FakeHealthWorker();
  const server = createServer({ home: await tempDir(t, 'health-'), log: fakeLog().log, secret: SECRET, healthWorker: () => asWorker(worker) });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const waiting = hiveFetch(`http://127.0.0.1:${port}/health/processes`);
  while (worker.tables.length === 0) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.deepEqual(worker.tables, [[]]);
  const at = Date.now();
  worker.answerTable({ at, cores: 4, ram: 500, rows: [] });
  assert.deepEqual(await (await waiting).json(), { at, ram: 500, activities: [], orphans: NO_ORPHANS });
});

test('GET /health/processes asks each distro of the saved workspaces once, and names it in the answer (#979)', async (t) => {
  const { home, repo } = await tempHive(t);
  const worker = new FakeHealthWorker();
  const asked: unknown[] = [];
  const X: Machine = {
    ...fakeWsl('X'),
    health: async (of) => {
      asked.push(of?.ptyIds);
      return { memory: { used: 1, total: 2 }, table: { at: 5, cores: 2, ram: 200, bootId: 'boot-1', rows: [] } };
    },
  };
  const exec = withToplevel(async () => ({ stdout: '' }));
  const server = createServer({ home, log: fakeLog().log, secret: SECRET, exec, machines: wslMachines(fakeMachine({ exec }), { X }), healthWorker: () => asWorker(worker) });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${await server.listen(undefined)}`;
  const body = settingsBody(repo);
  const onX = (name: string) => ({ ...body.workspaces[0], name, path: `/home/u/${name}`, machine: 'wsl:X' });
  const saved = await send(base, 'POST', '/settings', { ...body, workspaces: [...body.workspaces, onX('site'), onX('api')] });
  assert.equal(saved.status, 200, await saved.text());
  const waiting = hiveFetch(`${base}/health/processes`);
  while (worker.tables.length === 0) await new Promise((resolve) => { setTimeout(resolve, 10); });
  const at = Date.now();
  worker.answerTable({ at, cores: 4, ram: 500, rows: [] });
  const answer = (await (await waiting).json()) as ProcessesSnapshot;
  assert.deepEqual([answer.at, answer.ram, answer.activities, answer.distros?.map(({ machine, bootId }) => [machine, bootId])], [at, 700, [], [['wsl:X', 'boot-1']]]);
  assert.deepEqual(asked.filter((ids) => ids !== undefined), [[]], 'two workspaces on one distro are one question');
});
