import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMainInvokeEvent } from 'electron';
import type { UpdateState } from '../src/types.js';
import { setLanguage, t as message } from '../src/ui/i18n.js';
import { type Fetch, type FetchAnswer, UPDATE_INTERVAL_MS } from '../src/update.js';
import { createViewerUpdates, registerUpdateIpc, sendUpdate, UPDATE_CHANNEL, updateItems, type ViewerUpdatesDeps } from '../src/update-viewer.js';

// The update check in the viewer (#1165) over fakes: a packaged app on a fake fetch that always answers a newer release, under mocked intervals

const RELEASE = 'https://github.com/acme/hive/releases/tag/v0.2.0';
const AVAILABLE: UpdateState = { kind: 'available', version: '0.2.0', url: RELEASE, downloadFailed: false };
const NONE: UpdateState = { kind: 'none' };
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const newer = (): Promise<FetchAnswer> => Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ tag_name: 'v0.2.0', html_url: RELEASE }) });

function rig(t: TestContext, over: Partial<ViewerUpdatesDeps> = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const fetched: string[] = [];
  const logs: string[] = [];
  const sent: UpdateState[] = [];
  const opened: string[] = [];
  const reads = { count: 0 };
  const fetch: Fetch = (url) => {
    fetched.push(url);
    return newer();
  };
  const updates = createViewerUpdates({
    isPackaged: true,
    readPackage: async () => {
      reads.count += 1;
      return { name: 'agent-hive', repository: 'github:acme/hive' };
    },
    current: '0.1.0',
    fetch,
    log: (line) => { logs.push(line); },
    broadcast: (state) => { sent.push(state); },
    openExternal: async (url) => { opened.push(url); },
    ...over,
  });
  const nextDay = async (): Promise<void> => {
    t.mock.timers.tick(UPDATE_INTERVAL_MS);
    await flush();
  };
  return { updates, fetched, logs, sent, opened, reads, nextDay };
}

test('an unpackaged viewer never checks: no package read, no request, the state none (#1165)', async (t) => {
  const h = rig(t, { isPackaged: false });
  await h.updates.apply(true);
  await h.nextDay();
  assert.deepEqual([h.reads.count, h.fetched, h.sent, h.updates.state()], [0, [], [], NONE]);
});

test('packaged and on: the package\'s repository is asked at once, a newer release is broadcast; applying on again changes nothing (#1165)', async (t) => {
  const h = rig(t);
  await h.updates.apply(true);
  assert.deepEqual(h.fetched, ['https://api.github.com/repos/acme/hive/releases/latest']);
  assert.deepEqual([h.sent, h.updates.state()], [[AVAILABLE], AVAILABLE]);
  await h.updates.apply(true);
  assert.equal(h.fetched.length, 1, 'no flip, no check');
  await h.nextDay();
  assert.equal(h.fetched.length, 2, 'the daily check');
});

test('off stops the checks and broadcasts none; on again checks at once, the repository read only once (#1165)', async (t) => {
  const h = rig(t);
  await h.updates.apply(true);
  await h.updates.apply(false);
  assert.deepEqual([h.sent, h.updates.state()], [[AVAILABLE, NONE], NONE]);
  await h.nextDay();
  assert.equal(h.fetched.length, 1, 'no check while off');
  await h.updates.apply(true);
  assert.deepEqual([h.fetched.length, h.updates.state(), h.reads.count], [2, AVAILABLE, 1]);
});

test('off while the package is still being read: nothing is asked (#1165)', async (t) => {
  const h = rig(t);
  const on = h.updates.apply(true);
  await h.updates.apply(false);
  await on;
  assert.deepEqual(h.fetched, []);
});

test('a package without a github repository, or one that cannot be read, logs one line and never checks (#1165)', async (t) => {
  const bare = rig(t, { readPackage: async () => ({ name: 'agent-hive' }) });
  await bare.updates.apply(true);
  assert.deepEqual([bare.logs, bare.fetched], [['update: package.json names no github:<owner>/<name> repository'], []]);
  t.mock.timers.reset();
  const broken = rig(t, { readPackage: () => Promise.reject(new Error('ENOENT')) });
  await broken.updates.apply(true);
  assert.deepEqual([broken.logs, broken.fetched], [['update: package.json: ENOENT'], []]);
});

test('openRelease opens the available release\'s URL, and rejects with nothing to open (#1165)', async (t) => {
  const h = rig(t);
  await assert.rejects(h.updates.openRelease(), { message: 'no release to open' });
  await h.updates.apply(true);
  await h.updates.openRelease();
  assert.deepEqual(h.opened, [RELEASE]);
});

test('sendUpdate sends window:update to every main window and through each one\'s detached windows (#1165)', () => {
  const got: unknown[][] = [];
  const target = (name: string) => ({
    win: { isDestroyed: () => name === 'gone', webContents: { send: (...args: unknown[]) => { got.push([name, ...args]); } } },
    detached: { send: (channel: string, value: unknown) => { got.push([`${name} detached`, channel, value]); } },
  });
  sendUpdate([target('a'), target('gone'), target('b')], AVAILABLE);
  assert.deepEqual(got, [['a', UPDATE_CHANNEL, AVAILABLE], ['a detached', UPDATE_CHANNEL, AVAILABLE], ['gone detached', UPDATE_CHANNEL, AVAILABLE], ['b', UPDATE_CHANNEL, AVAILABLE], ['b detached', UPDATE_CHANNEL, AVAILABLE]]);
});

test('window:updateState answers the state and window:openRelease opens the release, each only for a page of ours (#1165)', async (t) => {
  const h = rig(t);
  const OURS = { page: 'ours' };
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  registerUpdateIpc({
    handle: (channel, listener) => { handlers.set(channel, listener); },
    senderWindow: (event: { sender: unknown }) => {
      if (event.sender !== OURS) throw new Error('janela não encontrada');
      return undefined;
    },
    updates: h.updates,
  });
  const invoke = async (channel: string, sender: unknown): Promise<unknown> => handlers.get(channel)?.({ sender } as unknown as IpcMainInvokeEvent);
  await h.updates.apply(true);
  assert.deepEqual(await invoke('window:updateState', OURS), AVAILABLE);
  await invoke('window:openRelease', OURS);
  assert.deepEqual(h.opened, [RELEASE]);
  await assert.rejects(invoke('window:updateState', { page: 'other' }), { message: 'janela não encontrada' });
  await assert.rejects(invoke('window:openRelease', { page: 'other' }), { message: 'janela não encontrada' });
  assert.deepEqual(h.opened, [RELEASE], 'nothing opened for a page that is not ours');
});

test('the menu bar line: none with no newer release; with one, an enabled line naming the version whose click opens it (#1165)', () => {
  setLanguage('en');
  assert.deepEqual(updateItems(NONE, () => undefined), []);
  let clicks = 0;
  const [line, ...rest] = updateItems(AVAILABLE, () => { clicks += 1; });
  assert.deepEqual(rest, []);
  assert.equal(line.label, message('main.updateAvailable', { version: '0.2.0' }));
  assert.notEqual(line.enabled, false);
  (line.click as () => void)();
  assert.equal(clicks, 1);
});
