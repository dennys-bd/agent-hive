import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HealthSnapshot } from '../src/health/types.js';
import { createServer } from '../src/server.js';
import { fakeLog } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// Each daemon here is in setup mode, as one whose config does not boot is: the route needs no live config

test('GET /health answers with no thread at all: the daemon\'s own figures, no other, and an empty history (#975)', async (t) => {
  const server = createServer({ home: await tempDir(t, 'health-'), log: fakeLog().log, secret: SECRET });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const res = await hiveFetch(`http://127.0.0.1:${port}/health`);
  assert.equal(res.status, 200);
  const { machine, daemon, history } = (await res.json()) as HealthSnapshot;
  assert.deepEqual([machine, history], [{ platform: process.platform }, { cpu: [], memory: [], swap: [] }]);
  assert.deepEqual([Object.keys(daemon).sort(), daemon.pid], [['pid', 'uptime'], process.pid]);
  const stranger = await fetch(`http://127.0.0.1:${port}/health`);
  await stranger.body?.cancel();
  assert.equal(stranger.status, 403);
});

test('the server samples from the moment it listens, serves what came, and ends the thread as it closes (#975)', async (t) => {
  const worker = new FakeHealthWorker();
  const server = createServer({ home: await tempDir(t, 'health-'), log: fakeLog().log, secret: SECRET, healthWorker: () => asWorker(worker) });
  t.after(() => server.close());
  assert.equal(worker.asked, 0);
  const port = await server.listen(undefined);
  assert.equal(worker.asked, 1);
  worker.answer({ cores: 4, rss: 50, memory: { used: 600, total: 1000 }, pressure: 'high' });
  const { machine, daemon, history } = (await (await hiveFetch(`http://127.0.0.1:${port}/health`)).json()) as HealthSnapshot;
  assert.deepEqual(machine, { platform: process.platform, cores: 4, memory: { used: 600, total: 1000 }, pressure: 'high' });
  assert.deepEqual([daemon.rss, history.memory.map((p) => p.value)], [50, [600]]);
  await server.close();
  assert.equal(worker.ended, true);
});
