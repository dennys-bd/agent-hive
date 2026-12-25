import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Machine } from '../src/machine.js';
import { type ServeOptions, serveMachine } from '../src/remote/machine-serve.js';
import { CHANNEL, type Mux } from '../src/remote/protocol.js';
import { fakeMachine } from './fake-machine.js';
import { pair, remote, type Sent } from './remote-pair.js';

const HELD = 'setInterval(() => undefined, 1000)'; // runs until it is killed
const OPTIONS = { cwd: tmpdir(), env: process.env };
const AFTER_EXIT_MS = 200; // past Node's own resume of unread output, which runs a tick after the exit

// `served` behind serveMachine; the link closes after the test, which kills whatever a failed one left running
function rig(t: TestContext, served: Machine = fakeMachine(), options?: ServeOptions): { host: Mux; sent: Sent[] } {
  const { host, machine: far, sent } = pair();
  serveMachine(far, served, options);
  t.after(() => host.close());
  return { host, sent };
}

const ask = (host: Mux, method: string, ...params: unknown[]): Promise<unknown> => host.request(CHANNEL.machine, method, params);
const begin = (host: Mux, key: string, script: string, onEvent?: (data: unknown) => void): Promise<unknown> =>
  host.request(CHANNEL.machine, 'process', [key, process.execPath, ['-e', script], OPTIONS], { onEvent });

test('process.read answers what a child printed before it exited, then null; the exit is one event and the request answers at the close (#1345)', async (t) => {
  const { host } = rig(t);
  const exits: unknown[] = [];
  const exited = new Promise<void>((resolve) => {
    void begin(host, 'k', 'process.stdout.write("late")', (data) => { exits.push(data); resolve(); }).then(() => exits.push('closed'));
  });
  await exited;
  await sleep(AFTER_EXIT_MS); // the first read comes after the exit: the output must still be there
  assert.equal(Buffer.from(await ask(host, 'process.read', 'k', 'stdout') as Uint8Array).toString(), 'late');
  assert.equal(await ask(host, 'process.read', 'k', 'stdout'), null);
  assert.equal(await ask(host, 'process.read', 'k', 'stderr'), null);
  await sleep(AFTER_EXIT_MS);
  assert.deepEqual(exits, [{ code: 0, signal: null }, 'closed']);
});

test('a key no longer held reads null, takes no write (EPIPE), and an end or a kill of it answers nothing (#1345)', async (t) => {
  const { host } = rig(t);
  assert.equal(await ask(host, 'process.read', 'gone', 'stdout'), null);
  await assert.rejects(ask(host, 'process.write', 'gone', Buffer.from('x')), remote('EPIPE'));
  assert.equal(await ask(host, 'process.end', 'gone'), undefined);
  assert.equal(await ask(host, 'process.kill', 'gone', 'SIGTERM'), undefined);
});

test('a key in use and params not of the shape are bad_params, and nothing starts for them (#1345)', async (t) => {
  let started = 0;
  const base = fakeMachine();
  const { host } = rig(t, { ...base, process: (...args) => { started += 1; return base.process(...args); } });
  const running = begin(host, 'k', HELD);
  await assert.rejects(begin(host, 'k', HELD), remote('bad_params'));
  const wrong: [string, ...unknown[]][] = [
    ['process', 'n', 'node'], ['process', 'n', 'node', [1], OPTIONS], ['process', 'n', 'node', [], { env: {} }], ['process', 1, 'node', [], OPTIONS],
    ['process.read', 'k', 'stdin'], ['process.write', 'k', 'text'], ['process.end'], ['process.kill', 'k'],
  ];
  for (const [method, ...params] of wrong) await assert.rejects(ask(host, method, ...params), remote('bad_params'), JSON.stringify([method, params]));
  assert.equal(started, 1);
  await ask(host, 'process.kill', 'k', 'SIGKILL');
  await Promise.all([ask(host, 'process.read', 'k', 'stdout'), ask(host, 'process.read', 'k', 'stderr')]);
  await running;
});

test('the link\'s end hands the child to endTree, once, and a command not found rejects with ENOENT (#1345)', async (t) => {
  const ended: (number | undefined)[] = [];
  const { host } = rig(t, fakeMachine(), { endTree: (child) => { ended.push(child.pid); child.kill('SIGKILL'); } });
  await assert.rejects(ask(host, 'process', 'n', 'no-such-command-1345', [], OPTIONS), remote('ENOENT'));
  const running = begin(host, 'k', 'process.stdout.write("up"); setInterval(() => undefined, 1000)');
  await ask(host, 'process.read', 'k', 'stdout');
  host.close();
  await assert.rejects(running, remote('link_closed'));
  await sleep(0);
  assert.deepEqual(ended.map((pid) => typeof pid), ['number']);
});
