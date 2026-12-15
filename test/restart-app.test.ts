import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMainInvokeEvent } from 'electron';
import { openAppCommand } from '../src/platform-commands.js';
import { type AppRestartDeps, createAppRestart, registerRestartIpc } from '../src/restart-app.js';
import { createViewerStop } from '../src/viewer-stop.js';

// The whole app's restart (#937) over fakes that record each call in order
const BUNDLE = '/Applications/Agent Hive.app';

function rig(over: Partial<AppRestartDeps> = {}, isConfirmed = true) {
  const calls: string[] = [];
  const note = (name: string) => (): void => { calls.push(name); };
  const stop = createViewerStop({
    confirm: async (action) => { calls.push(`confirm ${action}`); return isConfirmed; },
    closeDetached: async () => true,
    stopDaemon: async () => { calls.push('stop'); },
  });
  const restart = createAppRestart({
    isPackaged: true, platform: 'darwin', bundle: BUNDLE, stop,
    releaseLock: note('release'), takeLock: note('take'), quit: note('quit'),
    run: async ([file, args]) => { calls.push([file, ...args].join(' ')); },
    startDaemon: async () => { calls.push('start'); },
    report: (err) => { calls.push(`report ${err.message}`); },
    ...over,
  });
  return { restart, calls };
}

test('restart asks, stops the daemon, frees the lock, opens the app again and only then quits (#937)', async () => {
  const { restart, calls } = rig();
  assert.equal(await restart(), true);
  assert.deepEqual(calls, ['confirm restart', 'stop', 'release', `/usr/bin/open -n ${BUNDLE}`, 'quit']);
});

test('a cancelled restart stops nothing and answers false (#937)', async () => {
  const { restart, calls } = rig({}, false);
  assert.equal(await restart(), false);
  assert.deepEqual(calls, ['confirm restart']);
});

test('an app that does not open keeps this one: the lock is taken back, the failure told, the daemon started (#937)', async () => {
  const { restart, calls } = rig({ run: () => Promise.reject(new Error('no app')) });
  await assert.rejects(restart(), { message: 'no app' });
  assert.deepEqual(calls, ['confirm restart', 'stop', 'release', 'take', 'report no app', 'start']);
});

test('when the daemon does not come back either, both failures are told (#937)', async () => {
  const { restart, calls } = rig({ run: () => Promise.reject(new Error('no app')), startDaemon: () => Promise.reject(new Error('no daemon')) });
  await assert.rejects(restart(), { message: 'no app' });
  assert.deepEqual(calls.slice(-2), ['report no app', 'report no daemon']);
});

test('a checkout, Linux and Windows are refused before anything stops (#937)', async () => {
  for (const over of [{ isPackaged: false }, { platform: 'linux' }, { platform: 'win32' }] as const) {
    const { restart, calls } = rig(over);
    await assert.rejects(restart(), /only the packaged macOS app/);
    assert.deepEqual(calls, []);
  }
  assert.throws(() => openAppCommand('linux', BUNDLE), { message: 'Opening an app is not supported on linux' });
});

test('window:restartApp answers a main window\'s page alone (#937)', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent) => unknown>();
  let isOurs = true;
  let restarts = 0;
  registerRestartIpc({
    handle: (channel, listener) => { handlers.set(channel, listener); },
    senderWindow: (_event, scope) => { if (!isOurs || scope !== 'main') throw new Error('not ours'); },
    restart: async () => { restarts += 1; return true; },
  });
  const call = handlers.get('window:restartApp');
  assert.ok(call);
  const event = {} as IpcMainInvokeEvent;
  assert.equal(await call(event), true);
  isOurs = false;
  assert.throws(() => call(event), { message: 'not ours' });
  assert.equal(restarts, 1);
});
