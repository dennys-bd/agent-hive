import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateState } from '../src/types.js';
import { isReleaseUrl } from '../src/update.js';
import { createElectronUpdate, releaseUrl } from '../src/update-electron.js';
import { type FakeToken, FakeUpdater, fakeToken } from './fake-updater.js';

// The electron-updater source (#1166) over a fake autoUpdater, under mocked intervals: a tick is the next day's check

const REPO = { owner: 'acme', name: 'hive' };
const URL_2 = 'https://github.com/acme/hive/releases/tag/v0.2.0';
const NONE: UpdateState = { kind: 'none' };
const DAY = 1000;
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function rig(t: TestContext) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const updater = new FakeUpdater();
  const logs: string[] = [];
  const changes: UpdateState[] = [];
  const source = createElectronUpdate({
    updater, newToken: fakeToken, repository: REPO, intervalMs: DAY,
    log: (line) => { logs.push(line); },
    onChange: (state) => { changes.push(state); },
  });
  const nextDay = async (): Promise<void> => {
    t.mock.timers.tick(DAY);
    await flush();
  };
  return { updater, logs, changes, source, nextDay };
}

type Rig = ReturnType<typeof rig>;

async function toDownloading(h: Rig): Promise<void> {
  await h.source.start();
  h.updater.emit('update-available', { version: '0.2.0' });
}

async function toReady(h: Rig): Promise<void> {
  await toDownloading(h);
  h.updater.emit('update-downloaded', { version: '0.2.0' });
  h.updater.finishDownload();
  await flush();
}

test('the release URL is the v<version> tag of the repository, one isReleaseUrl keeps (#1166)', () => {
  assert.equal(releaseUrl(REPO, '0.2.0'), URL_2);
  assert.equal(isReleaseUrl(releaseUrl(REPO, '0.2.0'), REPO), true);
});

test('creation turns off electron-updater\'s own download, its install on quit and its logger (#1166)', (t) => {
  const { updater } = rig(t);
  assert.deepEqual([updater.autoDownload, updater.autoInstallOnAppQuit, updater.logger], [false, false, null]);
});

test('start checks at once; a found version is available, then downloading with one token (#1166)', async (t) => {
  const h = rig(t);
  await toDownloading(h);
  assert.equal(h.updater.checks, 1);
  assert.deepEqual(h.changes, [
    { kind: 'available', version: '0.2.0', url: URL_2, downloadFailed: false },
    { kind: 'downloading', version: '0.2.0', url: URL_2 },
  ]);
  assert.equal(h.updater.tokens.length, 1);
});

test('progress sets a rounded percent and the finished download sets ready (#1166)', async (t) => {
  const h = rig(t);
  await toDownloading(h);
  h.updater.emit('download-progress', { percent: 41.6 });
  assert.deepEqual(h.source.state(), { kind: 'downloading', version: '0.2.0', url: URL_2, percent: 42 });
  h.updater.emit('update-downloaded', { version: '0.2.0' });
  h.updater.finishDownload();
  await flush();
  assert.deepEqual(h.source.state(), { kind: 'ready', version: '0.2.0', url: URL_2 });
});

test('a failed download logs one line and falls back to available with downloadFailed (#1166)', async (t) => {
  const h = rig(t);
  await toDownloading(h);
  h.updater.emit('error', new Error('connection closed'));
  h.updater.failDownload('connection closed');
  await flush();
  assert.deepEqual(h.logs, ['update: download: connection closed']);
  assert.deepEqual(h.source.state(), { kind: 'available', version: '0.2.0', url: URL_2, downloadFailed: true });
});

test('a failed check logs one line and keeps the state (#1166)', async (t) => {
  const h = rig(t);
  h.updater.checkAnswer = () => Promise.reject(new Error('offline'));
  await h.source.start();
  assert.deepEqual([h.logs, h.source.state()], [['update: offline'], NONE]);
});

test('stop during a download cancels its token and sets none; the cancellation that follows is not logged; events are then ignored (#1166)', async (t) => {
  const h = rig(t);
  await toDownloading(h);
  const [token] = h.updater.tokens as FakeToken[];
  h.source.stop();
  assert.equal(token.isCancelled, true);
  h.updater.failDownload('cancelled');
  await flush();
  assert.deepEqual([h.logs, h.source.state(), h.changes.at(-1)], [[], NONE, NONE]);
  h.updater.emit('update-available', { version: '0.3.0' });
  assert.deepEqual(h.source.state(), NONE, 'a stopped source ignores events');
});

test('the daily check is skipped while downloading or ready (#1166)', async (t) => {
  const h = rig(t);
  await toDownloading(h);
  await h.nextDay();
  assert.equal(h.updater.checks, 1, 'downloading');
  h.updater.emit('update-downloaded', { version: '0.2.0' });
  await h.nextDay();
  assert.equal(h.updater.checks, 1, 'ready');
});

test('after a failed download the daily check runs again (#1166)', async (t) => {
  const h = rig(t);
  await toDownloading(h);
  h.updater.failDownload('connection closed');
  await flush();
  await h.nextDay();
  assert.equal(h.updater.checks, 2);
});

test('install throws unless ready, then quits and installs silently with a relaunch, once (#1166)', async (t) => {
  const h = rig(t);
  assert.throws(() => h.source.install(), { message: 'no update ready to install' });
  await toReady(h);
  h.source.install();
  assert.deepEqual(h.updater.installs, [[true, true]]);
});

test('an install electron-updater refuses throws the error it dispatched (#1166)', async (t) => {
  const h = rig(t);
  await toReady(h);
  h.updater.installError = new Error('APPIMAGE env is not defined');
  assert.throws(() => h.source.install(), { message: 'APPIMAGE env is not defined' });
  assert.deepEqual(h.source.state(), { kind: 'ready', version: '0.2.0', url: URL_2 });
});
