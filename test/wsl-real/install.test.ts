// An install's terminal on the real distro (#1338), through the server in setup mode: the release behind the commands, the command on the
// ConPTY's screen, and a typed line that cancels it. Nothing is installed: the lane's user has no sudo.
import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { WebSocket } from 'ws';
import { SECRET_HEADER } from '../../src/secret.js';
import type { DistroInstall, MachinesEvent } from '../../src/types.js';
import { wslVersionOf } from '../../src/wsl/wsl-version.js';
import { hiveFetch, SECRET } from '../secret-client.js';
import { openHive } from './hive-rig.js';
import { DISTRO, realWsl, stdoutOf, within } from './real-wsl.js';

const SCREEN_MS = 30_000;
const EVENT_MS = 120_000; // the read after the terminal starts the server's own helper in the distro
const GIT_COMMAND = 'sudo apt-get update && sudo apt-get install -y git';
const EVENT = /event: machines\ndata: (.*)\n\n/;

// The first `machines` event of the state stream, listened for from now on
async function machinesEvent(base: string): Promise<{ event: Promise<MachinesEvent> }> {
  const { body } = await hiveFetch(`${base}/events`, { signal: AbortSignal.timeout(EVENT_MS) });
  assert.ok(body !== null);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const next = async (): Promise<MachinesEvent> => {
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) assert.fail('the state stream ended with no machines event');
      text += decoder.decode(value, { stream: true });
      const data = EVENT.exec(text)?.[1];
      if (data === undefined) continue;
      await reader.cancel();
      return JSON.parse(data) as MachinesEvent;
    }
  };
  const event = next();
  event.catch(() => undefined); // a test that failed before it waits for the event reports its own failure
  return { event };
}

function attach(t: TestContext, base: string, ptyId: string): { ws: WebSocket; screen(): string } {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ptys/${ptyId}/pty`, { headers: { origin: base, [SECRET_HEADER]: SECRET } });
  let output = '';
  ws.on('message', (data) => { output += data.toString(); });
  ws.on('error', (err) => t.diagnostic(`socket: ${err.message}`));
  t.after(() => ws.terminate());
  return { ws, screen: () => stripVTControlCharacters(output) };
}

test('the real distro gets its commands, and its terminal shows one and runs nothing on a typed line (#1338)', async (t) => {
  const { machine } = realWsl(t);
  const kernel = await stdoutOf(machine, 'cat', ['/proc/sys/kernel/osrelease']); // its helper also keeps the distro running through the test
  const version = wslVersionOf(() => kernel);
  const { base } = await openHive(t);
  const route = `${base}/machines/${encodeURIComponent(`wsl:${DISTRO}`)}/installs`;
  const { installs } = (await (await hiveFetch(route)).json()) as { installs: DistroInstall[] };
  const commandOf = (tool: string): string | undefined => installs.find((i) => i.tool === tool)?.command;
  assert.equal(commandOf('git'), GIT_COMMAND);
  assert.equal(commandOf('node') === undefined, version === 1, `WSL ${version}`);

  const { event } = await machinesEvent(base);
  const opened = await hiveFetch(`${route}/git`, { method: 'POST', headers: { 'x-hive-ui': '1' } });
  assert.equal(opened.status, 200);
  const { ptyId } = (await opened.json()) as { ptyId: string };
  const { ws, screen } = attach(t, base, ptyId);
  await within(SCREEN_MS, async () => screen().includes(GIT_COMMAND), 'the command on the screen', screen);
  ws.send(JSON.stringify({ type: 'input', data: 'no\r' }));
  const { machine: read, machines } = await event;
  assert.equal(read, `wsl:${DISTRO}`);
  const row = machines.find((m) => m.id === read);
  assert.deepEqual([row?.status, row?.used], ['ready', false]);
});
