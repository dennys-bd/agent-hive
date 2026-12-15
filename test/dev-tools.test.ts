import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDevTools, type DevToolsDeps, observe, parseReading } from '../src/dev-tools.js';
import type { DevToolsRecord, DevToolsStore } from '../src/dev-tools-store.js';
import { HIVE_APP_ID } from '../src/platform-commands.js';
import type { Exec } from '../src/types.js';
import { fakeLog } from './fakes.js';

// The Developer Tools permission (#937) over a fake exec: macOS is simulated, so every test runs on any OS
const TERMINAL = { bundle: 'com.example.terminal', name: 'Terminal' };
const HIVE = { bundle: HIVE_APP_ID, name: 'Agent Hive' };
const DENIED = 2;
const ALLOWED = 3;
const answer = (status: number, app: { bundle: string | null; name: string | null } = TERMINAL, pid = 10): string => JSON.stringify({ status, pid, started: 5, ...app });

function memoryStore(): DevToolsStore {
  let records = new Map<string, DevToolsRecord>();
  return { get: (id) => records.get(id), set: (id, record) => { records = new Map([...records, [id, record]]); } };
}

// step: what one command is, by its tool and its script, so an order reads as words
function step(file: string, args: readonly string[]): string {
  if (file === '/usr/bin/tccutil') return 'reset';
  if (file === '/usr/bin/open') return 'pane';
  return args.at(-1)?.includes('requestDeveloperToolAccess') ? 'request' : 'check';
}

function rig(reply: (name: string) => string | Error, over: Partial<DevToolsDeps> = {}) {
  const ran: string[] = [];
  const { log, lines } = fakeLog();
  const exec: Exec = async (file, args) => {
    const name = step(file, args);
    ran.push(name);
    const out = reply(name);
    if (out instanceof Error) throw out;
    return { stdout: out };
  };
  return { devTools: createDevTools({ exec, platform: 'darwin', isRun: false, store: memoryStore(), log, ...over }), ran, lines };
}

const reading = (isAuthorized: boolean, process = '10:5') => ({ isAuthorized, process, app: { id: 'a', name: 'A' } });

test('observe: allowed in the process seen not allowed is reopen, in another one allowed (#937)', () => {
  const off = observe(undefined, reading(false));
  assert.deepEqual(off, { record: { wasAllowed: false, losses: 0, notAllowedIn: '10:5' }, status: 'notAllowed' });
  const on = observe(off.record, reading(true));
  assert.deepEqual(on, { record: { wasAllowed: true, losses: 0, notAllowedIn: '10:5' }, status: 'reopen' });
  assert.equal(observe(on.record, reading(true)).status, 'reopen', 'a restart of the daemon alone stays under the same app process');
  assert.equal(observe(on.record, reading(true, '11:9')).status, 'allowed');
  assert.deepEqual(observe(undefined, reading(true)), { record: { wasAllowed: true, losses: 0 }, status: 'allowed' });
});

test('observe: each loss counts once, however many times it is read (#937)', () => {
  const allowed: DevToolsRecord = { wasAllowed: true, losses: 0 };
  const lost = observe(allowed, reading(false));
  assert.equal(lost.record.losses, 1);
  assert.equal(observe(lost.record, reading(false)).record.losses, 1);
  const again = observe(lost.record, reading(true, '11:9'));
  assert.equal(observe(again.record, reading(false, '12:9')).record.losses, 2);
});

test('parseReading: only status 3 is authorized; no app, or text that is not the answer, reads as nothing (#937)', () => {
  for (const status of [0, 1, DENIED]) assert.equal(parseReading(answer(status))?.isAuthorized, false, String(status));
  assert.deepEqual(parseReading(answer(ALLOWED)), { isAuthorized: true, process: '10:5', app: { id: TERMINAL.bundle, name: TERMINAL.name } });
  for (const text of ['', 'oops', 'null', '3', answer(ALLOWED, { bundle: null, name: null })]) assert.equal(parseReading(text), undefined, text);
});

test('info: not supported on Linux, on Windows and in a benchmark run, with nothing executed (#937)', async () => {
  for (const over of [{ platform: 'linux' }, { platform: 'win32' }, { isRun: true }] as const) {
    const { devTools, ran } = rig(() => answer(ALLOWED), over);
    assert.equal(devTools.isSupported, false);
    assert.deepEqual(await devTools.info(), { supported: false });
    assert.deepEqual(ran, []);
  }
});

test('info: names the app and its status, and two calls at once run one check (#937)', async () => {
  const { devTools, ran } = rig(() => answer(DENIED, HIVE));
  const [first, second] = await Promise.all([devTools.info(), devTools.info()]);
  assert.deepEqual(first, { supported: true, status: 'notAllowed', app: { id: HIVE_APP_ID, name: 'Agent Hive', isHive: true }, losses: 0 });
  assert.deepEqual([second, ran], [first, ['check']]);
  await devTools.info();
  assert.deepEqual(ran, ['check', 'check'], 'the next call checks again');
});

test('info: two apps keep separate histories, so starting from a terminal after allowing the Hive is no loss (#937)', async () => {
  let current = answer(ALLOWED, HIVE);
  const { devTools } = rig(() => current);
  await devTools.info();
  current = answer(DENIED, TERMINAL);
  const info = await devTools.info();
  assert.deepEqual(info, { supported: true, status: 'notAllowed', app: { id: TERMINAL.bundle, name: 'Terminal', isHive: false }, losses: 0 });
});

test('info: a failed or timed out check is unknown, logged once until a check answers, and changes no history (#937)', async () => {
  let reply: string | Error = answer(ALLOWED);
  const { devTools, lines } = rig(() => reply);
  await devTools.info();
  reply = new Error('timed out');
  for (let n = 0; n < 3; n += 1) assert.deepEqual(await devTools.info(), { supported: true, status: 'unknown' });
  assert.deepEqual(lines, ['ERROR dev tools: not checked: timed out']);
  reply = answer(ALLOWED);
  assert.equal((await devTools.info() as { losses: number }).losses, 0);
  reply = 'oops';
  await devTools.info();
  assert.equal(lines.length, 2);
});

test('open: while not allowed the Hive\'s old entry goes first, a terminal\'s never does, and the pane opens last (#937)', async () => {
  for (const [app, order] of [[HIVE, ['check', 'reset', 'request', 'pane']], [TERMINAL, ['check', 'request', 'pane']]] as const) {
    const { devTools, ran } = rig(() => answer(DENIED, app));
    await devTools.open();
    assert.deepEqual(ran, order);
  }
});

test('open: allowed, waiting for the reopen or unknown only opens the pane (#937)', async () => {
  const allowed = rig(() => answer(ALLOWED, HIVE));
  await allowed.devTools.open();
  assert.deepEqual(allowed.ran, ['check', 'pane']);
  let status = DENIED;
  const reopen = rig(() => answer(status, HIVE));
  await reopen.devTools.info();
  status = ALLOWED;
  await reopen.devTools.open();
  assert.deepEqual(reopen.ran, ['check', 'check', 'pane']);
  const unknown = rig((name) => (name === 'check' ? new Error('no') : ''));
  await unknown.devTools.open();
  assert.deepEqual(unknown.ran, ['check', 'pane']);
});

test('open: a failed reset or request is logged and the pane still opens; a pane that fails rejects (#937)', async () => {
  const { devTools, ran, lines } = rig((name) => (name === 'check' ? answer(DENIED, HIVE) : name === 'pane' ? '' : new Error('refused')));
  await devTools.open();
  assert.deepEqual(ran, ['check', 'reset', 'request', 'pane']);
  assert.deepEqual(lines, ['ERROR dev tools: /usr/bin/tccutil: refused', 'ERROR dev tools: /usr/bin/osascript: refused']);
  const broken = rig((name) => (name === 'pane' ? new Error('no pane') : answer(ALLOWED)));
  await assert.rejects(broken.devTools.open(), { message: 'no pane' });
});
