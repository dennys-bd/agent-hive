import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { initialState } from '../src/orchestrator.js';
import { POLL_INTERVAL_MS } from '../src/polling.js';
import { createServer } from '../src/server.js';
import { saveState } from '../src/state-store.js';
import type { NextPicks, State } from '../src/types.js';
import { AUTH, fakeLog, fakeSourceFactory, fakeSpawn, GITHUB_ENTRY, STAGES, tempHive, withToplevel } from './fakes.js';
import { send, settingsBody } from './review-server.js';
import { hiveFetch, SECRET } from './secret-client.js';

// What only the clock changes (#1394): a delay that ends and a sample that leaves the budget's window. No event announces them, so the tick
// sends the state again. No worker is allowed and the source was just read, so the tick polls nothing and any frame is its own.
const HOUR_MS = 3_600_000;
const SPENT_FOR_MS = 80_000; // the sample leaves the hour between the second tick (60 s) and the third (90 s)
const QUIET_MS = 200;
const WAIT_MS = 5000;

/** The picks of every State the stream carries, as they arrive. */
async function streamed(base: string): Promise<NextPicks[]> {
  const seen: NextPicks[] = [];
  const reader = (await hiveFetch(`${base}/events`)).body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const read = async (): Promise<void> => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      const frames = (text + decoder.decode(chunk.value, { stream: true })).split('\n\n');
      text = frames.pop() ?? '';
      for (const frame of frames) if (frame.startsWith('data: ')) seen.push((JSON.parse(frame.slice('data: '.length)) as State & { picks: NextPicks }).picks);
    }
  };
  void read().catch(() => undefined); // the server's close ends the stream
  return seen;
}

async function start(t: TestContext): Promise<string> {
  const { home, repo } = await tempHive(t);
  await saveState(home, { ...initialState(0), usage: [{ at: new Date(Date.now() - HOUR_MS + SPENT_FOR_MS).toISOString(), tokens: 100 }] });
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, log: fakeLog().log, exec: withToplevel(async () => ({ stdout: '' })) });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const body = { ...settingsBody(repo, [{ ...STAGES[0], after: '1m' }]), auth: AUTH, sources: [GITHUB_ENTRY], budget: { maxTokensPerHour: 100 } };
  assert.equal((await send(base, 'POST', '/settings', body)).status, 200);
  await server.poll(); // the save's own poll runs in the background: settle it
  return base;
}

test('the stream carries the picks; the tick sends them again when a delay ends or the budget window moves on, and not when nothing changed (#1394)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const seen = await streamed(await start(t));
  const kinds = (): string[] | undefined => Object.values(seen.at(-1)?.holds ?? {})[0]?.map((h) => h.kind);
  const until = async (expected: string[]): Promise<void> => {
    for (let left = WAIT_MS; left > 0 && kinds()?.join() !== expected.join(); left -= 20) await sleep(20);
    assert.deepEqual(kinds(), expected);
  };
  await until(['delay', 'signal', 'budget', 'workerLimit']);
  await sleep(QUIET_MS); // what the boot still sends
  const before = seen.length;
  t.mock.timers.tick(POLL_INTERVAL_MS);
  await sleep(QUIET_MS);
  assert.equal(seen.length, before, '30 s in, nothing changed');
  t.mock.timers.tick(POLL_INTERVAL_MS);
  await until(['signal', 'budget', 'workerLimit']);
  t.mock.timers.tick(POLL_INTERVAL_MS);
  await until(['signal', 'workerLimit']);
});
