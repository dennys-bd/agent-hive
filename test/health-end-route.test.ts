// POST /health/processes/end (#981): what each body and each outcome answers.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PTY_RECORDS_FILE } from '../src/health/pty-records.js';
import type { EndOutcome } from '../src/health/types.js';
import { createServer } from '../src/server.js';
import { fakeLog } from './fakes.js';
import { asWorker, FakeHealthWorker } from './health-fake-worker.js';
import { send } from './review-server.js';
import { SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const PATH = '/health/processes/end';
const BODY = { machine: 'local', pid: 4242, startKey: 's', ptyId: 'E' };
const RECORDS = { records: [{ id: 'E', machine: 'local', startedAt: 1, exitedAt: 2 }, { id: 'D', machine: 'wsl:X', startedAt: 1, exitedAt: 2 }] };

// In setup mode, as health-processes-route.test.ts: no activity owns anything, and the records are the last boot's
async function start(t: TestContext): Promise<{ base: string; worker: FakeHealthWorker; lines: string[] }> {
  const home = await tempDir(t, 'health-');
  await writeFile(join(home, PTY_RECORDS_FILE), JSON.stringify(RECORDS));
  const worker = new FakeHealthWorker();
  const { log, lines } = fakeLog();
  const server = createServer({ home, log, secret: SECRET, healthWorker: () => asWorker(worker) });
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${await server.listen(undefined)}`, worker, lines };
}

test('a body that is not a process is a 400, and nothing is asked (#981)', async (t) => {
  const { base, worker } = await start(t);
  const wrong = [
    {}, { ...BODY, machine: undefined }, { ...BODY, machine: 4 }, { ...BODY, startKey: undefined }, { ...BODY, ptyId: 4 }, { ...BODY, pid: '4242' },
    { ...BODY, pid: 1 }, { ...BODY, pid: -4242 }, { ...BODY, pid: 42.5 }, { ...BODY, machine: 'wsl:X', ptyId: 'D' }, { ...BODY, machine: 'wsl:X', ptyId: 'D', bootId: 4 }, [BODY],
  ];
  for (const body of wrong) assert.equal((await send(base, 'POST', PATH, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(worker.ends, []);
});

test('an id with no record on that machine is refused; a distro that is not connected fails (#981)', async (t) => {
  const { base, worker } = await start(t);
  for (const body of [{ ...BODY, ptyId: 'unknown' }, { ...BODY, ptyId: 'D' }, { ...BODY, machine: 'wsl:X', bootId: 'b' }]) {
    const res = await send(base, 'POST', PATH, body);
    assert.deepEqual([res.status, ((await res.json()) as { code: string }).code], [409, 'not_orphan'], JSON.stringify(body));
  }
  const off = await send(base, 'POST', PATH, { ...BODY, machine: 'wsl:X', ptyId: 'D', bootId: 'b' });
  assert.deepEqual([off.status, ((await off.json()) as { code: string }).code], [502, 'failed']);
  assert.deepEqual(worker.ends, []);
});

test('each outcome has its answer, and its log line names the pid, the machine and the outcome alone (#981)', async (t) => {
  const { base, worker, lines } = await start(t);
  const ending = async (outcome: EndOutcome): Promise<[number, { outcome?: string; code?: string; error?: string }]> => {
    const asked = worker.ends.length;
    const waiting = send(base, 'POST', PATH, { ...BODY, more: 'ignored' });
    while (worker.ends.length === asked) await new Promise((resolve) => { setTimeout(resolve, 10); });
    worker.answerEnd(outcome);
    const res = await waiting;
    return [res.status, (await res.json()) as object];
  };
  assert.deepEqual(await ending('ended'), [200, { outcome: 'ended' }]);
  assert.deepEqual(await ending('gone'), [200, { outcome: 'gone' }]);
  for (const [outcome, status] of [['unproven', 409], ['failed', 502]] as const) {
    const [got, { code, error }] = await ending(outcome);
    assert.deepEqual([got, code, typeof error], [status, outcome, 'string']);
  }
  const { machine: _machine, ...target } = BODY;
  assert.deepEqual(worker.ends[0], target);
  assert.deepEqual(lines.filter((line) => line.includes('end of pid')), ['ended', 'gone', 'unproven', 'failed'].map((outcome) => `INFO health: end of pid 4242 on local: ${outcome}`));
});

test('403 without the secret, and without the dashboard\'s header (#981)', async (t) => {
  const { base, worker } = await start(t);
  const stranger = await fetch(`${base}${PATH}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(BODY) });
  await stranger.body?.cancel();
  assert.deepEqual([stranger.status, (await send(base, 'POST', PATH, BODY, false)).status, worker.ends], [403, 403, []]);
});
