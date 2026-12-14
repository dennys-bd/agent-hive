import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMainInvokeEvent } from 'electron';
import type { UpdateState } from '../src/types.js';
import { setLanguage, t as message } from '../src/ui/i18n.js';
import { type Fetch, type FetchAnswer, UPDATE_INTERVAL_MS } from '../src/update.js';
import { createViewerUpdates, registerUpdateIpc, sendUpdate, UPDATE_CHANNEL, updateItems, type ViewerUpdatesDeps } from '../src/update-viewer.js';
import { FakeUpdater, fakeToken } from './fake-updater.js';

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
  const loads = { count: 0 };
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
    platform: 'darwin',
    env: {},
    loadUpdater: async () => {
      loads.count += 1;
      throw new Error('not loaded on this platform');
    },
    ...over,
  });
  const nextDay = async (): Promise<void> => {
    t.mock.timers.tick(UPDATE_INTERVAL_MS);
    await flush();
  };
  return { updates, fetched, logs, sent, opened, reads, loads, nextDay };
}

const READY: UpdateState = { kind: 'ready', version: '0.2.0', url: RELEASE };
const APPIMAGE_ENV = { APPIMAGE: '/opt/apps/agent-hive-0.1.0-x64.AppImage', APPDIR: '/tmp/.mount_agent' };

// A packaged viewer on a platform electron-updater serves, its autoUpdater the fake
function electronRig(t: TestContext, over: Partial<ViewerUpdatesDeps> = {}) {
  const updater = new FakeUpdater();
  const h = rig(t, { platform: 'win32', loadUpdater: async () => ({ updater, newToken: fakeToken }), ...over });
  const toReady = async (): Promise<void> => {
    await h.updates.apply(true);
    updater.emit('update-available', { version: '0.2.0' });
    updater.emit('update-downloaded', { version: '0.2.0' });
  };
  return { ...h, updater, toReady };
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
    installUpdate: async () => undefined,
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

test('the menu bar line: none with no newer release; available opens it; downloading is disabled; ready installs (#1165, #1166)', () => {
  setLanguage('en');
  assert.deepEqual(updateItems(NONE, () => undefined, () => undefined), []);
  const clicks: string[] = [];
  const open = (): void => { clicks.push('open'); };
  const install = (): void => { clicks.push('install'); };
  const [available, ...rest] = updateItems(AVAILABLE, open, install);
  assert.deepEqual(rest, []);
  assert.equal(available.label, message('main.updateAvailable', { version: '0.2.0' }));
  assert.notEqual(available.enabled, false);
  (available.click as () => void)();
  const [failed] = updateItems({ kind: 'available', version: '0.2.0', url: RELEASE, downloadFailed: true }, open, install);
  assert.equal(failed.label, message('main.updateAvailable', { version: '0.2.0' }));
  const [busy] = updateItems({ kind: 'downloading', version: '0.2.0', url: RELEASE }, open, install);
  assert.deepEqual([busy.label, busy.enabled], [message('main.updateDownloading', { version: '0.2.0' }), false]);
  const [busyPercent] = updateItems({ kind: 'downloading', version: '0.2.0', url: RELEASE, percent: 42 }, open, install);
  assert.equal(busyPercent.label, message('main.updateDownloadingPercent', { version: '0.2.0', percent: 42 }));
  const [ready] = updateItems(READY, open, install);
  assert.equal(ready.label, message('main.updateReady', { version: '0.2.0' }));
  assert.notEqual(ready.enabled, false);
  (ready.click as () => void)();
  assert.deepEqual(clicks, ['open', 'install']);
});

test('on win32 and on a Linux AppImage electron-updater is the source and GitHub\'s API is never asked (#1166)', async (t) => {
  for (const over of [{ platform: 'win32' as const }, { platform: 'linux' as const, env: APPIMAGE_ENV }]) {
    const h = electronRig(t, over);
    await h.updates.apply(true);
    h.updater.emit('update-available', { version: '0.2.0' });
    assert.deepEqual([h.fetched, h.updater.checks, h.updates.state().kind], [[], 1, 'downloading']);
    t.mock.timers.reset();
  }
});

test('on darwin and on Linux without an AppImage the #1165 check runs and electron-updater is never loaded (#1166)', async (t) => {
  for (const over of [{ platform: 'darwin' as const }, { platform: 'linux' as const, env: {} }]) {
    const h = rig(t, over);
    await h.updates.apply(true);
    assert.deepEqual([h.loads.count, h.fetched.length, h.updates.state()], [0, 1, AVAILABLE]);
    t.mock.timers.reset();
  }
});

test('an unpackaged viewer on win32 never loads electron-updater (#1166)', async (t) => {
  const h = rig(t, { isPackaged: false, platform: 'win32' });
  await h.updates.apply(true);
  assert.deepEqual([h.loads.count, h.fetched, h.updates.state()], [0, [], NONE]);
});

test('an electron-updater that fails to load logs one line and falls back to the #1165 check (#1166)', async (t) => {
  const h = rig(t, { platform: 'win32', loadUpdater: () => Promise.reject(new Error('Cannot find module')) });
  await h.updates.apply(true);
  assert.deepEqual([h.logs, h.fetched.length, h.updates.state()], [['update: electron-updater: Cannot find module'], 1, AVAILABLE]);
});

test('install: refused on the #1165 check and before ready; on ready electron-updater quits and installs (#1166)', async (t) => {
  const plain = rig(t);
  await plain.updates.apply(true);
  assert.throws(() => plain.updates.install(), { message: 'no update to install' });
  t.mock.timers.reset();
  const h = electronRig(t);
  await h.updates.apply(true);
  assert.throws(() => h.updates.install(), { message: 'no update ready to install' });
  h.updater.emit('update-available', { version: '0.2.0' });
  h.updater.emit('update-downloaded', { version: '0.2.0' });
  h.updates.install();
  assert.deepEqual(h.updater.installs, [[true, true]]);
});

test('window:installUpdate runs main\'s install only on ready and only for a page of ours (#1166)', async (t) => {
  const h = electronRig(t);
  const OURS = { page: 'ours' };
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  let installs = 0;
  registerUpdateIpc({
    handle: (channel, listener) => { handlers.set(channel, listener); },
    senderWindow: (event: { sender: unknown }) => {
      if (event.sender !== OURS) throw new Error('janela não encontrada');
      return undefined;
    },
    updates: h.updates,
    installUpdate: async () => { installs += 1; },
  });
  const invoke = async (sender: unknown): Promise<unknown> => handlers.get('window:installUpdate')?.({ sender } as unknown as IpcMainInvokeEvent);
  await assert.rejects(invoke(OURS), { message: 'no update ready to install' });
  await h.toReady();
  await assert.rejects(invoke({ page: 'other' }), { message: 'janela não encontrada' });
  assert.equal(installs, 0);
  await invoke(OURS);
  assert.equal(installs, 1);
});
