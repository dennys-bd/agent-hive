import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import { ALL_AGENTS } from '../src/agents.js';
import type { Machine } from '../src/machine.js';
import { unavailableMachine } from '../src/machines.js';
import { createPtyHost, type SpawnPty } from '../src/pty-host.js';
import { createDistroInstalls, type DistroInstalls } from '../src/server-installs-distro.js';
import { createServer } from '../src/server.js';
import { TOOL_PAGES } from '../src/tool-pages.js';
import type { DistroInstall, MachinesEvent } from '../src/types.js';
import { installsFor } from '../src/wsl/distro-install.js';
import type { WslDeps } from '../src/wsl/wsl-exe.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { type FakePty, fakeLog, fakePtys, fakeSourceFactory, fakeSpawn, tempHive } from './fakes.js';
import { fixedDetected } from './fixtures/detected.js';
import { hiveFetch, SECRET } from './secret-client.js';

const DEBIAN = 'ID=debian\n5.15.167.4-microsoft-standard-WSL2\n';
const FEDORA = 'ID=fedora\n5.15.167.4-microsoft-standard-WSL2\n';
const COMMANDS = new Map(installsFor({ isApt: true, wslVersion: 2 }).map((i) => [i.tool, i.command]));
const HOST_CWD = 'host-cwd';

interface Over { platform?: NodeJS.Platform; release?: string | Error; reading?: Promise<void>; missing?: number; spawnPty?: SpawnPty; stateOf?: (id: string) => string | undefined }
interface Rig { base: string; installs: DistroInstalls; ptys: FakePty[]; events: MachinesEvent[]; asked: string[]; ran: string[]; lines: string[]; forgotten: string[] }

// wsl.exe's listings, A and B running and C stopped, and the one cat a release is read by. `ran`: every call that reached a distro. `asked`:
// every machine the registry was asked for, the only way to a helper. `missing`: how many of those answers have no node yet
async function rig(t: TestContext, { platform = 'win32', release = DEBIAN, reading, missing = 0, spawnPty, stateOf = () => undefined }: Over = {}): Promise<Rig> {
  const [asked, ran, events]: [string[], string[], MachinesEvent[]] = [[], [], []];
  const listing = (args: string[]): string => (args.includes('-v') ? '' : args.includes('--running') ? 'A\r\nB\r\n' : 'A\r\nB\r\nC\r\n');
  const run: WslDeps['run'] = async (_file, args) => {
    if (args[0] === '-l') return { stdout: Buffer.from(listing(args), 'utf16le'), stderr: Buffer.alloc(0) };
    ran.push(args.join(' '));
    await reading;
    if (release instanceof Error) throw release;
    return { stdout: Buffer.from(release), stderr: Buffer.alloc(0) };
  };
  const forgotten: string[] = [];
  let left = missing;
  const machineOf = (id: string): Machine => {
    asked.push(id);
    left -= 1;
    return left >= 0 ? unavailableMachine(id, 'node_missing') : fakeWsl(id.slice('wsl:'.length), { agents: ALL_AGENTS, exec: async () => ({ stdout: '{"loggedIn": true}' }) });
  };
  const local = fakeMachine({ agents: ALL_AGENTS, exec: async () => ({ stdout: '{"loggedIn": true}' }) });
  const fake = fakePtys();
  const { log, lines } = fakeLog();
  const installs = createDistroInstalls({
    machines: {
      machines: { local, for: ({ machine }) => machineOf(String(machine)) }, platform, wsl: { command: ['wsl.exe'], run, env: { HOST: '1' } },
      config: () => undefined, detected: fixedDetected(ALL_AGENTS, []), language: () => 'en', onDetected: async () => undefined, hasWinget: () => false,
      ghOf: () => ({ token: async () => 'a-token', login: async () => 'someone', invalidate: () => undefined }),
      stateOf, forget: (id) => { forgotten.push(id); },
    },
    ptys: createPtyHost(spawnPty ?? fake.spawnPty), hostCwd: HOST_CWD, onRead: (event) => { events.push(event); }, log,
  });
  const app = express();
  app.use(express.json());
  installs.register(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, installs, ptys: fake.ptys, events, asked, ran, lines, forgotten };
}

interface Answer { status: number; body: { ptyId?: string; error?: string; installs?: DistroInstall[] } }
async function call(r: Rig, method: string, machine: string, tool = '', body?: unknown): Promise<Answer> {
  const init = body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(`${r.base}/machines/${encodeURIComponent(machine)}/installs${tool === '' ? '' : `/${tool}`}`, { method, ...init });
  return { status: res.status, body: (await res.json()) as Answer['body'] };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not met in time');
}

test('GET answers the seven tools of a running distro no workspace uses, and asks no machine (#1338)', async (t) => {
  const r = await rig(t);
  assert.deepEqual(await call(r, 'GET', 'wsl:A'), { status: 200, body: { installs: installsFor({ isApt: true, wslVersion: 2 }) } });
  assert.deepEqual([r.ran, r.asked], [['-d A --exec cat /etc/os-release /proc/sys/kernel/osrelease'], []]);
});

test('GET answers only the pages when the release cannot be read, and the log names the distro alone (#1338)', async (t) => {
  const r = await rig(t, { release: new Error('something the distro printed') });
  assert.deepEqual((await call(r, 'GET', 'wsl:A')).body.installs, installsFor(undefined));
  assert.deepEqual(r.lines, ['INFO install wsl:A: its release could not be read']);
});

test('POST opens the table\'s command in a terminal of the distro, whatever the body says, and asks no machine before it ends (#1338)', async (t) => {
  const r = await rig(t);
  const { status, body } = await call(r, 'POST', 'wsl:A', 'git', { command: 'id' });
  assert.equal(status, 200);
  const [pty] = r.ptys;
  assert.deepEqual([pty?.file, pty?.args.slice(0, 5)], ['wsl.exe', ['-d', 'A', '--exec', 'sh', '-c']]);
  assert.deepEqual(pty?.args.slice(-2), [COMMANDS.get('git'), 'Press Enter to run this command in A, or Ctrl+C to cancel.']);
  assert.deepEqual([pty?.options.cwd, pty?.options.env], [HOST_CWD, { HOST: '1', TERM: 'xterm-256color', WSLENV: 'TERM' }]);
  assert.ok(r.installs.has(body.ptyId ?? ''));
  assert.deepEqual(r.asked, []);
});

test('a stopped distro, an unknown one, an unknown tool and a tool with no command are refused, and nothing opens (#1338)', async (t) => {
  const r = await rig(t, { release: FEDORA });
  const stopped = { status: 409, body: { error: 'C is stopped: run wsl -d C on Windows', code: 'machine_unavailable', machine: 'wsl:C', reason: 'stopped' } };
  assert.deepEqual(await call(r, 'GET', 'wsl:C'), stopped);
  assert.deepEqual(await call(r, 'POST', 'wsl:C', 'git'), stopped);
  assert.deepEqual(await call(r, 'GET', 'wsl:Gone'), { status: 404, body: { error: 'Gone (not found)' } });
  assert.deepEqual(await call(r, 'POST', 'wsl:Gone', 'git'), { status: 404, body: { error: 'Gone (not found)' } });
  assert.deepEqual(await call(r, 'POST', 'wsl:A', 'id'), { status: 404, body: { error: 'unknown tool' } });
  assert.deepEqual(r.ran, [], 'nothing ran in a distro');
  assert.deepEqual(await call(r, 'POST', 'wsl:A', 'git'), {
    status: 409, body: { error: `The Hive has no command to install git in A: see ${TOOL_PAGES.git}`, code: 'install_page_only', machine: 'wsl:A', url: TOOL_PAGES.git },
  });
  assert.deepEqual(r.ptys, []);
});

test('one terminal per distro: the same tool answers the open one, two at once open one, another tool is refused, another distro has its own (#1338)', async (t) => {
  const r = await rig(t);
  const [first, second] = await Promise.all([call(r, 'POST', 'wsl:A', 'gh'), call(r, 'POST', 'wsl:A', 'gh')]);
  assert.equal(first.status, 200);
  assert.deepEqual([second, await call(r, 'POST', 'wsl:A', 'gh')], [first, first]);
  assert.equal(r.ptys.length, 1);
  assert.deepEqual(await call(r, 'POST', 'wsl:A', 'node'), {
    status: 409, body: { error: 'A already has a terminal open to install gh', code: 'install_busy', machine: 'wsl:A', tool: 'gh' },
  });
  assert.equal((await call(r, 'POST', 'wsl:B', 'node')).status, 200);
  assert.equal(r.ptys.length, 2);
});

test('once the terminal ends, whatever its code, one event carries the distro read in full, and another tool can be opened (#1338)', async (t) => {
  for (const code of [0, 130]) {
    const r = await rig(t);
    const { body } = await call(r, 'POST', 'wsl:A', 'git');
    r.ptys[0]?.emit('what apt printed');
    r.ptys[0]?.exit(code);
    await until(() => r.events.length === 1);
    const [event] = r.events;
    assert.deepEqual([event?.type, event?.machine, event?.wsl], ['machines', 'wsl:A', true]);
    assert.deepEqual(event?.machines.map((m) => [m.id, m.status, m.used]), [['local', 'ready', false], ['wsl:A', 'ready', false], ['wsl:B', 'not_checked', false], ['wsl:C', 'stopped', false]]);
    assert.equal(r.installs.has(body.ptyId ?? ''), false);
    assert.ok(!r.lines.some((line) => line.includes('apt')), r.lines.join('\n'));
    assert.equal((await call(r, 'POST', 'wsl:A', 'node')).status, 200);
  }
});

test('after a node install that ended well, a distro still without node is read once more; after any other end, once (#1338)', async (t) => {
  const readsAfter = async (tool: string, code: number, missing: number): Promise<[number, string | undefined]> => {
    const r = await rig(t, { missing });
    await call(r, 'POST', 'wsl:A', tool);
    r.ptys[0]?.exit(code);
    await until(() => r.events.length === 1);
    return [r.asked.length, r.events[0]?.machines[1]?.status];
  };
  assert.deepEqual(await readsAfter('node', 0, 1), [2, 'ready']);
  assert.deepEqual(await readsAfter('node', 0, 5), [2, 'node_missing']);
  assert.deepEqual(await readsAfter('node', 1, 5), [1, 'node_missing']);
  assert.deepEqual(await readsAfter('git', 0, 5), [1, 'node_missing']);
});

test('DELETE closes the terminal and answers once it exited; with none open it is a 404 (#1338)', async (t) => {
  const r = await rig(t);
  assert.equal((await call(r, 'DELETE', 'wsl:A')).status, 404);
  await call(r, 'POST', 'wsl:A', 'git');
  let isAnswered = false;
  const closed = call(r, 'DELETE', 'wsl:A').then((answer) => { isAnswered = true; return answer; });
  await until(() => r.ptys[0]?.killed === 1);
  assert.equal(isAnswered, false);
  r.ptys[0]?.exit(1);
  assert.deepEqual(await closed, { status: 200, body: { ok: true } });
  await until(() => r.events.length === 1);
});

test('a POST while a DELETE waits for the exit opens a new terminal after it, for the same tool or another (#1338)', async (t) => {
  for (const tool of ['git', 'node']) {
    const r = await rig(t);
    const first = await call(r, 'POST', 'wsl:A', 'git');
    const closed = call(r, 'DELETE', 'wsl:A');
    await until(() => r.ptys[0]?.killed === 1);
    let isAnswered = false;
    const next = call(r, 'POST', 'wsl:A', tool).then((answer) => { isAnswered = true; return answer; });
    await sleep(30);
    assert.equal(isAnswered, false, 'the dying terminal is never handed out');
    r.ptys[0]?.exit(1);
    assert.equal((await closed).status, 200);
    const { status, body } = await next;
    assert.equal(status, 200);
    assert.notEqual(body.ptyId, first.body.ptyId);
    assert.equal(r.ptys.length, 2);
  }
});

test('close() ends the open terminals, waits for them, sends no event and lets no other open (#1338)', async (t) => {
  const r = await rig(t);
  await call(r, 'POST', 'wsl:A', 'git');
  let isClosed = false;
  const closed = r.installs.close().then(() => { isClosed = true; });
  assert.equal(r.ptys[0]?.killed, 1);
  await sleep(10);
  assert.equal(isClosed, false);
  r.ptys[0]?.exit(1);
  await closed;
  assert.deepEqual(await call(r, 'POST', 'wsl:A', 'git'), { status: 503, body: { error: 'closing' } });
  assert.deepEqual([r.events, r.asked, r.ptys.length], [[], [], 1]);
});

test('a terminal asked for before close() and still reading its distro never opens (#1338)', async (t) => {
  let finish = (): void => undefined;
  const r = await rig(t, { reading: new Promise<void>((resolve) => { finish = resolve; }) });
  const opening = call(r, 'POST', 'wsl:A', 'git');
  await until(() => r.ran.length === 1);
  await r.installs.close();
  finish();
  assert.equal((await opening).status, 503);
  assert.deepEqual(r.ptys, []);
});

test('a terminal that cannot start answers 500 with its message and leaves the distro free (#1338)', async (t) => {
  const fake = fakePtys();
  let failures = 1;
  const r = await rig(t, { spawnPty: (...args) => { failures -= 1; if (failures >= 0) throw new Error('no wsl.exe'); return fake.spawnPty(...args); } });
  assert.deepEqual(await call(r, 'POST', 'wsl:A', 'git'), { status: 500, body: { error: 'no wsl.exe' } });
  assert.equal((await call(r, 'POST', 'wsl:A', 'gh')).status, 200);
});

test('off win32 no distro is found; the local machine\'s installs are another route\'s (#1338)', async (t) => {
  const r = await rig(t, { platform: 'darwin' });
  assert.deepEqual(await call(r, 'GET', 'wsl:A'), { status: 404, body: { error: 'A (not found)' } });
  assert.equal((await call(r, 'POST', 'wsl:A', 'git')).status, 404);
  const local = await fetch(`${r.base}/machines/local/installs/git`, { method: 'POST' });
  assert.deepEqual([local.status, (await local.text()).includes('Cannot POST')], [404, true]);
});

test('the server has the routes before its first configuration (#1338)', async (t) => {
  const { home } = await tempHive(t);
  const { log } = fakeLog();
  const server = createServer({ secret: SECRET, home, log, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, exec: async () => ({ stdout: '' }) });
  const port = await server.listen(0);
  t.after(() => server.close());
  // a distro no lane has: off win32 none is found, and on the Windows lane wsl.exe lists no such name
  const route = `http://127.0.0.1:${port}/machines/wsl%3Ahive-1338-none/installs`;
  for (const res of [await hiveFetch(route), await hiveFetch(`${route}/git`, { method: 'POST', headers: { 'x-hive-ui': '1' } })]) {
    assert.equal(res.status, 404);
    assert.match(((await res.json()) as { error: string }).error, /^hive-1338-none \(/);
  }
});

test('a stopped distro whose Node failed can have it installed, and the read after forgets the failure (#1314)', async (t) => {
  const r = await rig(t, { stateOf: (id) => (id === 'wsl:C' ? 'node_failed' : undefined) });
  assert.equal((await call(r, 'POST', 'wsl:C', 'node')).status, 200);
  r.ptys[0]?.exit(0);
  await until(() => r.events.length === 1);
  assert.deepEqual(r.forgotten, ['wsl:C']);
});
