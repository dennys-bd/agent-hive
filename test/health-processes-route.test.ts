import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';
import { fakeLog } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// Each daemon here is in setup mode, as in health-route.test.ts: it has no activity, and the route answers all the same

test('GET /health/processes answers with no thread: no time and no activity; and 403 without the secret (#978)', async (t) => {
  const server = createServer({ home: await tempDir(t, 'health-'), log: fakeLog().log, secret: SECRET });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const res = await hiveFetch(`http://127.0.0.1:${port}/health/processes`);
  assert.deepEqual([res.status, await res.json()], [200, { activities: [] }]);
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
  assert.deepEqual(await (await waiting).json(), { at, ram: 500, activities: [] });
});
