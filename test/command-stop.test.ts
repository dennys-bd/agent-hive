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
const PLAIN = `"${NODE}" child.cjs plain.pid`;
// sh and sleep, not node: node puts SIGHUP back to its default as it starts, which undoes nohup
const NOHUP = `nohup sh -c 'echo "$$;" > nohup.pid; exec sleep 300' >/dev/null 2>&1 &`;
// a node whose child has a hidden console of its own, as many dev tools start theirs
const PARENT = "require('node:child_process').spawn(process.execPath, ['child.cjs', 'plain.pid'], { stdio: 'ignore', windowsHide: true }); setInterval(() => {}, 1000);\n";
interface Shape { name: string; command: string; files: string[] }
// Each leaves another gap between the pty and the child on win32: the shell itself, a script in its place (pnpm's shim), a script's child
const SHAPES: Shape[] = [
  { name: 'a background child', command: `${PLAIN} & wait`, files: ['plain.pid'] },
  { name: 'a script that execs its program', command: './shim', files: ['plain.pid'] },
  { name: 'a script\'s background script', command: './outer', files: ['plain.pid'] },
  { name: 'a nohup script', command: 'nohup ./shim >/dev/null 2>&1 & wait', files: ['plain.pid'] },
  { name: 'a program\'s own child', command: `"${NODE}" parent.cjs`, files: ['plain.pid'] },
  // win32 has no hangup to ignore
  ...(process.platform === 'win32' ? [] : [{ name: 'a child that ignores the hangup', command: `${PLAIN} & ${NOHUP} wait`, files: ['plain.pid', 'nohup.pid'] }]),
];
const SCRIPT_MODE = 0o755;

async function writeCommands(dir: string): Promise<void> {
  await writeFile(join(dir, 'child.cjs'), CHILD);
  await writeFile(join(dir, 'parent.cjs'), PARENT);
  await writeFile(join(dir, 'shim'), `#!/bin/sh\nexec ${PLAIN}\n`, { mode: SCRIPT_MODE });
  await writeFile(join(dir, 'outer'), '#!/bin/sh\n./shim & wait\n', { mode: SCRIPT_MODE });
}

const ended = new Set<number>(); // proved gone: their numbers may be another process's by the cleanup

async function pidIn(t: TestContext, path: string): Promise<number> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const match = /^(\d+);/.exec(await readFile(path, 'utf8').catch(() => ''));
    if (match) {
      const pid = Number(match[1]);
      t.after(() => { if (!ended.has(pid) && isAlive(pid)) process.kill(pid, 'SIGKILL'); }); // a failed assertion must not leave it running
      return pid;
    }
    if (Date.now() > deadline) assert.fail(`no pid in ${path}`);
    await sleep(POLL_MS);
  }
}

for (const { name, command, files } of SHAPES) test(`stopping a command ends ${name}, and the run reads as done and stopped (#971)`, { skip: NO_PTY, timeout: 60_000 }, async (t) => {
  const dir = await tempDir(t, 'command-stop-');
  await writeCommands(dir);
  const ptys = createPtyHost(nodePtySpawn);
  const ptyId = randomUUID();
  const errors: string[] = [];
  const handle = launchInternalPty(
    { ptyId, slug: 'hive-971-stop', cwd: dir, port: CLOSED_PORT, terminal: true, run: { command, env: {}, endTree: true } },
    { onExit: () => undefined, onError: (message) => { errors.push(message); } },
    { ptys, secretFile: join(dir, 'hive.secret'), commandShims: join(dir, 'home', 'command-shims') },
  );
  t.after(() => handle.kill());
  await handle.started;
  const runs = createCommandRunStore();
  const channel = commandChannel('hive', 'stop');
  runs.begin({ activityId: 'a1', name: 'stop', ptyId, channelId: channel.id }, 'hive');
  feedConsole({ ptys, consoleStore: createConsoleStore(() => MAX_LINES) }, channel, ptyId, {
    label: '#1', onTimeout: () => undefined, onEnd: (code, isStopped) => runs.end(ptyId, code, isStopped),
  });
  const pids = await Promise.all(files.map((file) => pidIn(t, join(dir, file))));
  await handle.kill();
  for (const [i, pid] of pids.entries()) {
    assert.equal(await gone(pid), true, files[i]);
    ended.add(pid);
  }
  const [run] = runs.list();
  assert.deepEqual([run?.state, run?.exitCode, run?.stopped], ['done', 0, true]);
  assert.deepEqual(errors.filter((message) => message.startsWith('stop:')), []);
});
