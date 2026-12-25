import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Machine, MachineChild } from '../src/machine.js';
import { muxChild } from '../src/machine-child.js';
import { createMuxMachine } from '../src/remote/machine-client.js';
import { type ServeOptions, serveMachine } from '../src/remote/machine-serve.js';
import { CHANNEL, type Mux } from '../src/remote/protocol.js';
import { fakeMachine } from './fake-machine.js';
import { hear, untilGone } from './hear-child.js';
import { pair, remote, type Sent, textFrames } from './remote-pair.js';

const HELD = 'setInterval(() => undefined, 1000)'; // runs until it is killed
const UP = `console.log(process.pid); ${HELD}`; // says its pid, so a test knows it runs and can ask whether it is gone
const OPTIONS = { cwd: tmpdir(), env: process.env };
const AFTER_EXIT_MS = 200; // past Node's own resume of unread output, which runs a tick after the exit
const SLICE = 64 * 1024;
const CHANNEL_BYTES = 4; // what a binary frame carries before its bytes

// `served` behind serveMachine, and the machine the host sees of it; the link closes after the test, which kills whatever a failed one left
function rig(t: TestContext, served: Machine = fakeMachine(), options?: ServeOptions): { host: Mux; sent: Sent[]; client: Machine } {
  const { host, machine: far, sent } = pair();
  serveMachine(far, served, options);
  t.after(() => host.close());
  return { host, sent, client: createMuxMachine(host, { id: 'wsl:X', pty: served.pty, info: { ...served.info(), platform: 'linux' } }) };
}
const run = (client: Machine, script: string): MachineChild => client.process(process.execPath, ['-e', script], OPTIONS);

const fakeChild = (stdin: Writable) =>
  Object.assign(new EventEmitter(), { stdin, stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, kill: () => true });

// Walks the frames in the order they were sent: a read of a stream while its last one is unanswered fails
function assertOneReadAtATime(sent: Sent[]): void {
  const open = new Map<unknown, string>();
  for (const one of sent) {
    for (const frame of textFrames([one], one.from)) {
      if (frame.t === 'res') open.delete(frame.id);
      if (frame.t !== 'req' || frame.method !== 'process.read') continue;
      const stream = (frame.params as string[])[1]!;
      assert.ok(![...open.values()].includes(stream), `two reads of ${stream} unanswered`);
      open.set(frame.id, stream);
    }
  }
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

test('a child that echoes stdin answers over 1 MiB byte for byte, from one write sent in slices, and closes when stdin ends (#1345)', async (t) => {
  const { client, sent } = rig(t);
  const bytes = randomBytes((3 << 19) + 7); // 1.5 MiB and a tail that fills no slice
  const child = run(client, 'process.stdin.pipe(process.stdout)');
  const heard = hear(child);
  child.stdin.end(bytes);
  await heard.closed;
  assert.ok(heard.stdout().equals(bytes));
  assert.deepEqual(heard.events, [['exit', 0, null], ['close', 0, null]]);
  const sizes = sent.flatMap(({ from, data }) => (from === 'host' && typeof data !== 'string' ? [data.length - CHANNEL_BYTES] : []));
  assert.ok(sizes.length > 1 && sizes.every((size) => size <= SLICE), `slices of ${Math.max(...sizes)}`);
  assert.equal(child.pid, undefined);
});

test('stdout and stderr arrive apart, and an exit code reaches exit and close (#1345)', async (t) => {
  const heard = hear(run(rig(t).client, 'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 7'));
  await heard.closed;
  assert.deepEqual([heard.stdout().toString(), heard.stderr().toString()], ['out', 'err']);
  assert.deepEqual(heard.events, [['exit', 7, null], ['close', 7, null]]);
});

test('a kill ends the process and arrives as its signal; kill answers true before the end and false after (#1345)', async (t) => {
  const child = run(rig(t).client, UP);
  const heard = hear(child);
  const pid = Number(await heard.line());
  assert.equal(child.kill(), true);
  await heard.closed;
  assert.deepEqual(heard.events, [['exit', null, 'SIGTERM'], ['close', null, 'SIGTERM']]);
  await untilGone(pid);
  assert.equal(child.kill(), false);
});

test('a child whose output nobody reads still closes (#1345)', async (t) => {
  const child = run(rig(t).client, 'process.stdout.write("x"); process.stderr.write("y")');
  assert.equal(await new Promise((resolve) => child.once('close', resolve)), 0);
});

test('a caller that stops reading stops the pulls, and no stream ever has two reads unanswered (#1345)', async (t) => {
  const { client, sent } = rig(t);
  const total = 8 << 20;
  const child = run(client, `process.stdout.write(Buffer.alloc(${total})); ${HELD}`);
  let got = 0;
  await new Promise<void>((resolve) => {
    // once: a listener that paused at every chunk would stop the drain after the exit too, and close would never fire
    child.stdout.once('data', (chunk: Buffer) => { got = chunk.length; child.stdout.pause(); resolve(); });
  });
  await sleep(AFTER_EXIT_MS);
  const pulled = sent.reduce((size, { from, data }) => size + (from === 'machine' && typeof data !== 'string' ? data.length : 0), 0);
  assert.ok(got > 0 && pulled < total / 4, `${pulled} bytes crossed for a caller that took ${got}`);
  const closed = new Promise((resolve) => child.once('close', resolve));
  child.kill('SIGKILL');
  await closed;
  assertOneReadAtATime(sent);
});

for (const order of ['destroy, then kill', 'kill, then destroy']) {
  test(`a caller that destroys stdout with output left still hears close after a kill: ${order} (#1345)`, async (t) => {
    const { client, sent } = rig(t);
    const child = run(client, `process.stdout.write(Buffer.alloc(${4 << 20})); ${HELD}`);
    const closed = new Promise((resolve) => child.once('close', (_code, signal) => resolve(signal)));
    await new Promise((resolve) => child.stdout.once('data', resolve));
    if (order.startsWith('kill')) child.kill('SIGKILL');
    child.stdout.destroy();
    if (order.startsWith('destroy')) child.kill('SIGKILL');
    assert.equal(await closed, 'SIGKILL');
    assertOneReadAtATime(sent);
  });
}

for (const [name, bytes] of [['nothing written', 0], ['a write the process has not read', 4 << 20]] as const) {
  test(`destroying stdin ends the process's input, with ${name} (#1345)`, async (t) => {
    const { client } = rig(t);
    const child = run(client, `console.log("up"); setTimeout(() => process.stdin.on("end", () => process.exit(3)).resume(), ${AFTER_EXIT_MS})`);
    const heard = hear(child);
    await heard.line();
    if (bytes > 0) child.stdin.write(Buffer.alloc(bytes), () => undefined);
    await sleep(0);
    child.stdin.destroy();
    await heard.closed;
    assert.deepEqual(heard.events, [['exit', 3, null], ['close', 3, null]]);
  });
}

test('a write a running process refuses is stdin\'s own error, with its code, and never the child\'s (#1345)', async (t) => {
  // a fake stdin: what a write to a closed pipe answers differs between systems
  const stdin = new Writable({ write: (_chunk, _encoding, done) => done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })) });
  const { client } = rig(t, { ...fakeMachine(), process: () => fakeChild(stdin) as unknown as MachineChild });
  const child = client.process('x', [], OPTIONS);
  const heard = hear(child);
  const refused = new Promise<NodeJS.ErrnoException>((resolve) => child.stdin.once('error', resolve));
  child.stdin.write('x');
  assert.equal((await refused).code, 'EPIPE');
  assert.deepEqual(heard.events, []);
});

test('a command not found is one error with ENOENT, then close, though something was written to it (#1345)', async (t) => {
  const child = rig(t).client.process('no-such-command-1345', [], OPTIONS);
  const heard = hear(child);
  child.stdin.write('x'); // no listener on stdin's error: one would fail the test
  await heard.closed;
  assert.deepEqual(heard.events, [['error', 'ENOENT', undefined], ['close', null, null]]);
});

test('the link closing ends the process and tells the caller once, a write in flight included (#1345)', async (t) => {
  const { host, client } = rig(t);
  const child = run(client, UP);
  const heard = hear(child);
  const pid = Number(await heard.line());
  child.stdin.write(randomBytes(4 << 20)); // the process never reads it; no listener on stdin's error, so one would fail the test
  await sleep(0);
  host.close();
  await heard.closed;
  assert.deepEqual(heard.events, [['error', 'machine_unavailable', 'link_closed'], ['close', null, null]]);
  await untilGone(pid);
});

test('a link closed after the exit with output still open is an error, then close with the exit\'s values (#1345)', async (t) => {
  // an exit whose pipes stay open: what a grandchild that holds them leaves
  const child = fakeChild(new PassThrough());
  const { host, client } = rig(t, { ...fakeMachine(), process: () => { setImmediate(() => child.emit('exit', 0, null)); return child as unknown as MachineChild; } });
  const far = client.process('x', [], OPTIONS);
  const heard = hear(far);
  await new Promise((resolve) => far.once('exit', resolve));
  host.close();
  await heard.closed;
  assert.deepEqual(heard.events, [['exit', 0, null], ['error', 'machine_unavailable', 'link_closed'], ['close', 0, null]]);
});

test('a kill before the link is there starts nothing and reports its signal; signal 0 is only a question (#1345)', async () => {
  const { host, sent } = pair();
  let arrive = (_mux: Mux): void => undefined;
  const link = new Promise<Mux>((resolve) => { arrive = resolve; });
  const child = muxChild(() => link, 'x', [], async () => OPTIONS);
  const heard = hear(child);
  assert.equal(child.kill(0), true);
  assert.equal(child.kill('SIGINT'), true);
  assert.deepEqual(heard.events, [], 'nothing fires before kill returned');
  await heard.closed;
  arrive(host);
  await sleep(0);
  assert.deepEqual([heard.events, sent], [[['exit', null, 'SIGINT'], ['close', null, 'SIGINT']], []]);
});

test('what was written and ended before the link is there reaches the process (#1345)', async (t) => {
  const { host } = rig(t);
  const child = muxChild(async () => { await sleep(AFTER_EXIT_MS); return host; }, process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], async () => OPTIONS);
  const heard = hear(child);
  child.stdin.write('early ');
  child.stdin.end('bytes');
  await heard.closed;
  assert.equal(heard.stdout().toString(), 'early bytes');
});
