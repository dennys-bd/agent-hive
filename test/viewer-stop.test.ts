import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createViewerStop, type StopAction, type ViewerStopDeps } from '../src/viewer-stop.js';

// The viewer's stop (#193, #194, #552, #1166) over fakes that record each call in order

function rig(over: Partial<ViewerStopDeps> = {}) {
  const calls: string[] = [];
  const stop = createViewerStop({
    confirm: async (action: StopAction) => { calls.push(`confirm ${action}`); return true; },
    closeDetached: async () => { calls.push('close'); return true; },
    stopDaemon: async () => { calls.push('stop'); },
    ...over,
  });
  const then = (): void => { calls.push('then'); };
  return { stop, calls, then };
}

test('run confirms, closes the detached windows, stops the daemon and only then continues (#1166)', async () => {
  const h = rig();
  assert.equal(await h.stop.run('quit', h.then), true);
  assert.deepEqual(h.calls, ['confirm quit', 'close', 'stop', 'then']);
});

test('a cancelled confirm closes, stops and continues nothing (#193)', async () => {
  const h = rig({ confirm: async () => false });
  assert.equal(await h.stop.run('restart', h.then), false);
  assert.deepEqual(h.calls, []);
});

test('a detached window that refuses to close stops and continues nothing (#552)', async () => {
  const calls: string[] = [];
  const h = rig({ closeDetached: async () => { calls.push('close'); return false; } });
  assert.equal(await h.stop.run('quit', () => { calls.push('then'); }), false);
  assert.deepEqual([calls, h.calls], [['close'], ['confirm quit']]);
});

test('a failed stop rejects, never continues, and releases the guard (#1166)', async () => {
  const h = rig({ stopDaemon: () => Promise.reject(new Error('port busy')) });
  await assert.rejects(h.stop.run('quit', h.then), { message: 'port busy' });
  assert.equal(h.calls.includes('then'), false);
  assert.equal(h.stop.isStopping(), false);
});

test('a second run while one is in flight returns false at once and calls nothing; isStopping holds only during a run (#194)', async () => {
  let answer: (yes: boolean) => void = () => undefined;
  const h = rig({ confirm: () => new Promise((resolve) => { answer = resolve; }) });
  assert.equal(h.stop.isStopping(), false);
  const first = h.stop.run('quit', h.then);
  assert.equal(h.stop.isStopping(), true);
  assert.equal(await h.stop.run('restart', h.then), false);
  answer(true);
  assert.equal(await first, true);
  assert.deepEqual([h.calls, h.stop.isStopping()], [['close', 'stop', 'then'], false]);
});
