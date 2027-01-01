import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { WorktreesSize } from '../src/health/types.js';
import { createServer } from '../src/server.js';
import { HOST_PATHS } from './fake-machine.js';
import { fakeLog, tempHive, WORKSPACE, withToplevel } from './fakes.js';
import { asSizeWorker, FakeSizeWorker } from './health-fake-worker.js';
import { send, settingsBody } from './review-server.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

test('GET /health/worktrees is refused in setup mode, and to a client without the secret (#982)', async (t) => {
  const server = createServer({ home: await tempDir(t, 'health-'), log: fakeLog().log, secret: SECRET });
  const url = `http://127.0.0.1:${await server.listen(undefined)}/health/worktrees`;
  t.after(() => server.close());
  for (const [res, status] of [[await hiveFetch(url), 409], [await fetch(url), 403]] as const) {
    await res.body?.cancel();
    assert.equal(res.status, status);
  }
});

test('GET /health/worktrees answers at once without a size, then with it (#982)', async (t) => {
  const { home, repo } = await tempHive(t);
  const workers: FakeSizeWorker[] = [];
  const server = createServer({
    home, log: fakeLog().log, secret: SECRET, exec: withToplevel(async () => ({ stdout: '' })),
    sizeWorker: (folder) => {
      const fake = new FakeSizeWorker(folder);
      workers.push(fake);
      return asSizeWorker(fake);
    },
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${await server.listen(undefined)}`;
  const saved = await send(base, 'POST', '/settings', settingsBody(repo));
  assert.equal(saved.status, 200, await saved.text());
  assert.equal(workers.length, 0, 'nothing is measured until somebody asks');
  const ask = async (): Promise<WorktreesSize> => (await (await hiveFetch(`${base}/health/worktrees`)).json()) as WorktreesSize;
  assert.deepEqual(await ask(), { unread: [], notRunning: [] });
  const [worker] = workers;
  assert.ok(worker?.folder.endsWith(HOST_PATHS.join('.hive', 'worktrees')), worker?.folder);
  worker.read({ size: 700 });
  await sleep(20);
  const { size, measuredAt, unread } = await ask();
  assert.deepEqual([size, unread, typeof measuredAt, workers.length], [700, [], 'number', 1]);
});

test('closing the server ends the walk in course (#982)', async (t) => {
  const { home, repo } = await tempHive(t);
  const { log, lines } = fakeLog();
  const workers: FakeSizeWorker[] = [];
  const server = createServer({
    home, log, secret: SECRET, exec: withToplevel(async () => ({ stdout: '' })),
    sizeWorker: (folder) => {
      const fake = new FakeSizeWorker(folder);
      workers.push(fake);
      return asSizeWorker(fake);
    },
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${await server.listen(undefined)}`;
  const saved = await send(base, 'POST', '/settings', settingsBody(repo));
  assert.equal(saved.status, 200, await saved.text());
  await (await hiveFetch(`${base}/health/worktrees`)).body?.cancel();
  await server.close();
  assert.equal(workers[0]?.ended, true);
  assert.deepEqual(lines.filter((line) => line.includes(`worktrees of ${WORKSPACE}`)), [], 'a quit is not a folder that could not be read');
});
