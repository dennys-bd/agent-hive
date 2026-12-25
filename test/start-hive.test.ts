import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DaemonBootError, type StartedDaemon } from '../src/daemon.js';
import { createStartHive } from '../src/start-hive.js';

const DAEMON: StartedDaemon = { port: 1, secret: 's' };
const timeout = new DaemonBootError('no answer', { outcome: 'timeout', pending: 42 });
const exited = new DaemonBootError('died', { outcome: 'exited' });

// Each start ends as the next entry says; `asked` is the pending each one got
function starts(...ends: (StartedDaemon | Error)[]) {
  const asked: (number | undefined)[] = [];
  const start = createStartHive({
    ensure: async (pending) => {
      const end = ends[asked.length];
      asked.push(pending);
      await Promise.resolve();
      if (end instanceof Error) throw end;
      return end;
    },
  });
  return { asked, start };
}

test('two calls share the start in flight, and the next one starts again (#1321)', async () => {
  const { asked, start } = starts(DAEMON, DAEMON);
  assert.deepEqual(await Promise.all([start(), start()]), [DAEMON, DAEMON]);
  assert.equal(asked.length, 1);
  await start();
  assert.equal(asked.length, 2);
});

test('a timeout\'s pending pid reaches the next start, until one ends another way (#1321)', async () => {
  const { asked, start } = starts(timeout, timeout, exited, timeout, DAEMON, DAEMON);
  await assert.rejects(start(), timeout);
  await assert.rejects(start(), timeout);
  await assert.rejects(start(), exited);
  await assert.rejects(start(), timeout);
  await start();
  await start();
  assert.deepEqual(asked, [undefined, 42, 42, undefined, 42, undefined]);
});
