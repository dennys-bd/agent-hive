import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPtyHost } from '../src/pty-host.js';
import { nodePtySpawn } from '../src/pty-spawn.js';
import { NO_SIGWINCH } from './posix-only.js';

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

test('a redraw asked at the pty\'s own grid reaches a real node program as a resize event, which it only sees if the pty stays off size for a while (#1216)', { skip: NO_SIGWINCH, timeout: 30_000 }, async (t) => {
  const host = createPtyHost(nodePtySpawn);
  host.spawn('P1', [process.execPath, '-e', `${PROGRAM} setInterval(() => {}, 1000)`], process.cwd(), { ...process.env }, undefined, GRID);
  t.after(() => { host.kill('P1'); });
  let output = '';
  host.subscribe('P1', (data) => { output += data; }, () => undefined);
  await until(() => output, 'READY');
  assert.equal(host.resize('P1', GRID.cols, GRID.rows, true), true);
  await until(() => output, 'REDRAWN');
});
