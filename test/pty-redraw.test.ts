import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPtyHost, REDRAW_HOLD_MS } from '../src/pty-host.js';
import { nodePtySpawn } from '../src/pty-spawn.js';
import type { TerminalSize } from '../src/terminal-wire.js';
import { fakePtys } from './fakes.js';
import { NO_SIGWINCH } from './posix-only.js';
import { NO_PTY } from './no-sandbox.js';

const GRID = { cols: 100, rows: 30 };
const WAIT_MS = 10_000;
const POLL_MS = 25;
// A program that, like claude, redraws only when node tells it the terminal's size changed
const PROGRAM = "process.stdout.on('resize', () => console.log('REDRAWN')); console.log('READY');";

async function until(read: () => string, marker: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!read().includes(marker)) {
    if (Date.now() > deadline) assert.fail(`no ${marker} in ${JSON.stringify(read())}`);
    await sleep(POLL_MS);
  }
}

test('a redraw asked at the pty\'s own grid reaches a real node program as a resize event, which it only sees if the pty stays off size for a while (#1216)', { skip: NO_SIGWINCH || NO_PTY, timeout: 30_000 }, async (t) => {
  const host = createPtyHost(nodePtySpawn);
  host.spawn('P1', [process.execPath, '-e', `${PROGRAM} setInterval(() => {}, 1000)`], process.cwd(), { ...process.env }, undefined, GRID);
  t.after(() => { host.kill('P1'); });
  let output = '';
  host.subscribe('P1', (data) => { output += data; }, () => undefined);
  await until(() => output, 'READY');
  assert.equal(host.resize('P1', GRID.cols, GRID.rows, true), true);
  await until(() => output, 'REDRAWN');
});

const ENV = { PATH: '/bin', HIVE_PTY_ID: 'W1' };
const WORKTREE = '/repo/.hive/worktrees/hive-1-task';
const CLAUDE = ['/bin/sh', '-c', 'claude'];
const gridOf = (pty: { options: { cols: number; rows: number } }): [number, number] => [pty.options.cols, pty.options.rows];

// A host with one worker, W1, at 200x50, whose clock the test drives (#1216)
function timed(t: TestContext, size?: TerminalSize) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const debug: string[] = [];
  const { spawnPty, ptys } = fakePtys();
  const host = createPtyHost(spawnPty, undefined, (message) => debug.push(message));
  host.spawn('W1', CLAUDE, WORKTREE, ENV, undefined, size);
  return { host, pty: ptys[0], ptys, debug, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test('a resize to the grid the pty already has, asked to redraw, puts the pty one row short, holds it, then returns it; without redraw it is dropped, however often a view posts it (#389, #808, #1216)', (t) => {
  const { host, pty, tick } = timed(t); // spawned at 200x50
  assert.equal(host.resize('W1', 200, 50), true);
  assert.equal(host.resize('W1', 200, 50), true); // two tabs switched back and forth with no size change: no SIGWINCH
  assert.deepEqual(pty.sizes, []);
  assert.equal(host.resize('W1', 200, 50, true), true);
  assert.deepEqual(pty.sizes, [[200, 49]]);
  tick(REDRAW_HOLD_MS - 1);
  assert.deepEqual(pty.sizes, [[200, 49]], 'still held a millisecond before the end');
  tick(1);
  assert.deepEqual(pty.sizes, [[200, 49], [200, 50]]);
  host.resize('W1', 200, 50);
  assert.deepEqual(pty.sizes, [[200, 49], [200, 50]], 'the host\'s grid is the pty\'s again: a plain post of it is dropped');
});

test('during the hold a post of the grid it returns to is dropped with or without redraw, and does not restart the timer (#1216)', (t) => {
  const { host, pty, tick } = timed(t);
  host.resize('W1', 200, 50, true);
  tick(REDRAW_HOLD_MS / 2);
  host.resize('W1', 200, 50, true);
  host.resize('W1', 200, 50);
  tick(REDRAW_HOLD_MS / 2);
  assert.deepEqual(pty.sizes, [[200, 49], [200, 50]], 'one way off, one way back, at the first hold\'s end');
});

test('during the hold another grid cancels the return and applies at once, and the cancelled return never fires (#1216)', (t) => {
  const { host, pty, tick } = timed(t);
  host.resize('W1', 200, 50, true);
  host.resize('W1', 120, 40);
  tick(REDRAW_HOLD_MS * 2);
  assert.deepEqual(pty.sizes, [[200, 49], [120, 40]]);
  host.resize('W1', 120, 40);
  assert.deepEqual(pty.sizes, [[200, 49], [120, 40]], 'the host\'s grid is the new one');
});

test('the pty\'s exit during the hold cancels the return: nothing resizes a pty that is gone (#1216)', (t) => {
  const { host, pty, tick } = timed(t);
  host.resize('W1', 200, 50, true);
  pty.exit(0);
  tick(REDRAW_HOLD_MS * 2);
  assert.deepEqual(pty.sizes, [[200, 49]]);
});

test('a resize to another grid reaches the pty once, redraw or not: the real change already sends SIGWINCH (#389)', (t) => {
  const { host, pty, tick } = timed(t);
  host.resize('W1', 120, 40, true);
  host.resize('W1', 100, 30);
  tick(REDRAW_HOLD_MS * 2);
  assert.deepEqual(pty.sizes, [[120, 40], [100, 30]]);
});

test('a one-row grid\'s redraw goes one row up and back, and the size it passed through never widens the fallback (#389, #808, #1216)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { spawnPty, ptys } = fakePtys();
  const host = createPtyHost(spawnPty);
  host.spawn('W1', CLAUDE, WORKTREE, ENV, undefined, { cols: 100, rows: 1 });
  host.resize('W1', 100, 1, true);
  t.mock.timers.tick(REDRAW_HOLD_MS);
  host.spawn('W2', CLAUDE, WORKTREE, ENV); // the fallback: the largest grid a page asked for
  assert.deepEqual([ptys[0].sizes, gridOf(ptys[1])], [[[100, 2], [100, 1]], [100, 1]]);
});

test('a redraw whose way back throws is caught and logged, and leaves the host\'s grid at the size the pty took, so the next post of the grid is not dropped (#389, #1216)', (t) => {
  const { host, pty, debug, tick } = timed(t); // spawned at 200x50
  const resizeOf = pty.resize;
  pty.resize = (cols, rows) => {
    if (rows === 50) throw new Error('ioctl(2) failed, EBADF'); // the fd closing under a racing exit, on the way back
    resizeOf(cols, rows);
  };
  host.resize('W1', 200, 50, true);
  assert.doesNotThrow(() => tick(REDRAW_HOLD_MS));
  assert.equal(debug.at(-1), 'pty W1 redraw failed: ioctl(2) failed, EBADF'); // node-pty's own error: no code, so its message
  pty.resize = resizeOf;
  host.resize('W1', 200, 50);
  assert.deepEqual(pty.sizes, [[200, 49], [200, 50]]);
});

test('the debug log names the grid a pty is born at, each size change by a page and each forced redraw, and nothing for a dropped post (#1216)', (t) => {
  const { host, debug, tick } = timed(t);
  host.resize('W1', 200, 50);
  host.resize('W1', 200, 50, true);
  host.resize('W1', 200, 50, true); // dropped during the hold
  tick(REDRAW_HOLD_MS);
  host.resize('W1', 120, 40);
  assert.deepEqual(debug, ['pty W1 born 200x50', 'pty W1 redraw 200x50', 'pty W1 resize 200x50 -> 120x40']);
});

test('the one-row-off size posted as a page\'s own grid during the hold stays, is logged and widens the fallback as any grid does (#1216)', (t) => {
  const { host, ptys, debug, tick } = timed(t, { cols: 100, rows: 1 });
  host.resize('W1', 100, 1, true); // goes up to 2 rows
  host.resize('W1', 100, 2);
  tick(REDRAW_HOLD_MS * 2);
  assert.deepEqual(ptys[0].sizes.at(-1), [100, 2]);
  assert.equal(debug.at(-1), 'pty W1 resize 100x1 -> 100x2');
  host.spawn('W2', CLAUDE, WORKTREE, ENV);
  assert.deepEqual(gridOf(ptys[1]), [100, 2]);
});

test('a pty spawned in the id of one still dying keeps its own hold when the old one exits, and the old one\'s return never fires (#696, #1216)', (t) => {
  const { host, ptys, tick } = timed(t);
  host.resize('W1', 200, 50, true);
  host.spawn('W1', CLAUDE, WORKTREE, ENV);
  host.resize('W1', 200, 50, true);
  ptys[0].exit(0);
  tick(REDRAW_HOLD_MS);
  assert.deepEqual([ptys[0].sizes, ptys[1].sizes], [[[200, 49]], [[200, 49], [200, 50]]]);
});
