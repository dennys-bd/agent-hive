import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCommandRunStore } from '../src/command-runs.js';
import { commandChannel, createConsoleStore } from '../src/console.js';
import { feedConsole } from '../src/console-feed.js';
import { createPtyHost } from '../src/pty-host.js';
import { nodePtySpawn } from '../src/pty-spawn.js';
import { launchInternalPty } from '../src/spawn-internal.js';
import { NO_PTY } from './no-sandbox.js';
import { gone, isAlive } from './process-probe.js';
import { tempDir } from './temp-dir.js';

// A command's stop on a real pty, on every OS (#971): each child writes its pid to a file, as a ConPTY's output is a screen, not a stream
const WAIT_MS = 20_000;
const POLL_MS = 50;
const MAX_LINES = 1000;
const CLOSED_PORT = 1; // the exit trailer's curl: a stopped shell never reaches it
const CHILD = "require('node:fs').writeFileSync(process.argv[2], process.pid + ';'); setInterval(() => {}, 1000);\n";
const NODE = process.execPath.replaceAll('\\', '/'); // Git's sh.exe reads a doubled backslash as one
const PLAIN = `"${NODE}" child.cjs plain.pid &`;
// sh and sleep, not node: node puts SIGHUP back to its default as it starts, which undoes nohup
const NOHUP = `nohup sh -c 'echo "$$;" > nohup.pid; exec sleep 300' >/dev/null 2>&1 &`;
const isWindows = process.platform === 'win32'; // no hangup to ignore there
const COMMAND = `${isWindows ? PLAIN : `${PLAIN} ${NOHUP}`} wait`;
const PID_FILES = isWindows ? ['plain.pid'] : ['plain.pid', 'nohup.pid'];

async function pidIn(t: TestContext, path: string): Promise<number> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const match = /^(\d+);/.exec(await readFile(path, 'utf8').catch(() => ''));
    if (match) {
      const pid = Number(match[1]);
      t.after(() => { if (isAlive(pid)) process.kill(pid, 'SIGKILL'); }); // a failed assertion must not leave it running
      return pid;
    }
    if (Date.now() > deadline) assert.fail(`no pid in ${path}`);
    await sleep(POLL_MS);
  }
}

test('stopping a command ends its background child and, off win32, its nohup one, and the run reads as done and stopped (#971)', { skip: NO_PTY, timeout: 60_000 }, async (t) => {
  const dir = await tempDir(t, 'command-stop-');
  await writeFile(join(dir, 'child.cjs'), CHILD);
  const ptys = createPtyHost(nodePtySpawn);
  const ptyId = randomUUID();
  const errors: string[] = [];
  const handle = launchInternalPty(
    { ptyId, slug: 'hive-971-stop', cwd: dir, port: CLOSED_PORT, terminal: true, run: { command: COMMAND, env: {}, endTree: true } },
    { onExit: () => undefined, onError: (message) => { errors.push(message); } },
    { ptys, secretFile: join(dir, 'hive.secret'), commandShims: join(dir, 'home', 'command-shims') },
  );
  t.after(() => handle.kill());
  await handle.started;
  const runs = createCommandRunStore();
  const channel = commandChannel('hive', 'stop');
  runs.begin({ activityId: 'a1', name: 'stop', ptyId, channelId: channel.id });
  feedConsole({ ptys, consoleStore: createConsoleStore(() => MAX_LINES) }, channel, ptyId, {
    label: '#1', onTimeout: () => undefined, onEnd: (code, isStopped) => runs.end(ptyId, code, isStopped),
  });
  const pids = await Promise.all(PID_FILES.map((file) => pidIn(t, join(dir, file))));
  await handle.kill();
  for (const [i, pid] of pids.entries()) assert.equal(await gone(pid), true, PID_FILES[i]);
  const [run] = runs.list();
  assert.deepEqual([run?.state, run?.exitCode, run?.stopped], ['done', 0, true]);
  assert.deepEqual(errors.filter((message) => message.startsWith('stop:')), []);
});
