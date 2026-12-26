import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeDaemonPort, writeDaemonSecret } from '../src/daemon-files.js';
import { createServer } from '../src/server.js';
import { bootTelemetry } from '../src/telemetry-boot.js';
import { runTelemetry } from '../src/telemetry-cli.js';
import { optIn, writeChoice } from '../src/telemetry-consent.js';
import { openTelemetryStore } from '../src/telemetry-store.js';
import { fakeLog } from './fakes.js';
import { SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const AT = Date.now(); // a fixed day passes the store's 7 days for an unsent event, and the daemon's boot prunes it
async function show(home: string, args: string[] = ['show']): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTelemetry(args, home, { out: (line) => { out.push(line); }, err: (line) => { err.push(line); } });
  return { code, out, err };
}

/** A home that said yes and has two events, the store closed. */
async function homeWithHistory(t: TestContext): Promise<{ home: string; installId: string | undefined }> {
  const home = await tempDir(t, 'telemetry-');
  const choice = optIn(undefined, new Date(AT).toISOString());
  writeChoice(home, choice);
  let now = AT;
  const store = await openTelemetryStore(home, fakeLog().log, () => now);
  const first = randomUUID();
  store?.add({ uuid: first, payload: '{"n":1}' });
  store?.settle([first], 'sent');
  now += 1_000;
  store?.add({ uuid: randomUUID(), payload: '{"n":2}' });
  store?.close();
  return { home, installId: choice.installId };
}

test('show prints the status, the id and each payload oldest first, with the daemon stopped (#761)', async (t) => {
  const { home, installId } = await homeWithHistory(t);
  const { code, out } = await show(home);
  assert.equal(code, 0);
  assert.match(out[0] ?? '', /^status: disabled \((no_key|ci|do_not_track)\)$/); // a checkout has no key; this test's own environment may block first
  assert.deepEqual(out.slice(1), [`installation id: ${installId}`, `${new Date(AT).toISOString()} sent {"n":1}`, `${new Date(AT + 1_000).toISOString()} pending {"n":2}`]);
});

test('with a daemon running, the status is the daemon\'s (#761)', async (t) => {
  const { home } = await homeWithHistory(t);
  const { log } = fakeLog();
  const telemetry = await bootTelemetry(home, log, {}, async () => ({ version: '0.1.0', telemetryKey: randomUUID() }));
  const server = createServer({ home, log, secret: SECRET, telemetry });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  writeDaemonPort(home, port);
  writeDaemonSecret(home, SECRET);
  const { out } = await show(home);
  assert.equal(out[0], 'status: enabled');
  assert.equal(out.length, 4);
});

test('a home with nothing stored says so and exits 0; any other argument is the usage and 2 (#761)', async (t) => {
  const home = await tempDir(t, 'telemetry-');
  const { code, out } = await show(home);
  assert.deepEqual([code, out.slice(1)], [0, ['installation id: none', 'no events stored']]);
  for (const args of [[], ['hide'], ['show', 'all']]) assert.deepEqual(await show(home, args), { code: 2, out: [], err: ['usage: hive telemetry show'] });
});
