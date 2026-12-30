import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { killTree } from '../src/kill-tree.js';
import { posixShell } from '../src/posix-shell.js';
import { createPtyHost, type PtyHost } from '../src/pty-host.js';
import { nodePtySpawn } from '../src/pty-spawn.js';
import { launchInternalPty } from '../src/spawn-internal.js';
import type { Exec, PtyHandle } from '../src/types.js';
import { listProcesses } from '../src/win-procs.js';
import { isAlive } from './process-probe.js';
import { tempDir } from './temp-dir.js';

// TEMPORARY (#971): which stop reaches a command's processes on the Windows lane. It reports and asserts nothing; the next commit removes it
const exec: Exec = promisify(execFile);
const NODE = process.execPath.replaceAll('\\', '/');
const CHILD = "require('node:fs').writeFileSync('child.pid', process.pid + ';'); setInterval(() => {}, 1000);\n";
const PARENT = "require('node:child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'inherit' }); setInterval(() => {}, 1000);\n";
const SHAPES: Record<string, string> = {
  background: `"${NODE}" child.cjs & wait`,
  single: `"${NODE}" child.cjs`,
  shim: './shim',
  deep: './outer',
  nohup: 'nohup ./shim >/dev/null 2>&1 & wait',
  native: `"${NODE}" parent.cjs`,
};
// biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own expansion
const BY_ENV = 'for f in $(grep -lzxF "HIVE_PTY_ID=$1" /proc/[0-9]*/environ 2>/dev/null); do cat "${f%/environ}/winpid"; echo; done';
interface Run { host: PtyHost; handle: PtyHandle; ptyId: string }
const STOPS: Record<string, (run: Run) => Promise<string>> = {
  byId: async ({ handle }) => { await Promise.race([handle.kill(), sleep(20_000)]); return ''; },
  ptyKill: async ({ host, ptyId }) => { host.kill(ptyId); return ''; },
  byEnv: async ({ ptyId }) => {
    const { stdout } = await exec(posixShell().shell, ['-c', BY_ENV, 'sh', ptyId]);
    const pids = stdout.split(/\s+/).filter(Boolean).map(Number);
    await Promise.all(pids.map((pid) => killTree(pid, 'win32', exec)));
    return `winpids=${pids.join(',')}`;
  },
};

async function until(ms: number, isDone: () => Promise<boolean>): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await isDone()) return true;
  return false;
}

for (const [shape, command] of Object.entries(SHAPES)) {
  for (const [name, stop] of Object.entries(STOPS)) {
    test(`probe ${shape} ${name}`, { skip: process.platform !== 'win32' && 'Windows only', timeout: 90_000 }, async (t) => {
      const dir = await tempDir(t, 'stop-probe-');
      await writeFile(join(dir, 'child.cjs'), CHILD);
      await writeFile(join(dir, 'parent.cjs'), PARENT);
      await writeFile(join(dir, 'shim'), `#!/bin/sh\nexec "${NODE}" child.cjs\n`);
      await writeFile(join(dir, 'outer'), '#!/bin/sh\n./shim & wait\n');
      const host = createPtyHost(nodePtySpawn);
      const ptyId = randomUUID();
      const handle = launchInternalPty({ ptyId, slug: 'probe', cwd: dir, port: 1, terminal: true, run: { command, env: {}, endTree: true } },
        { onExit: () => undefined, onError: (m) => t.diagnostic(`PROBE error ${m}`) }, { ptys: host, secretFile: join(dir, 's'), commandShims: join(dir, 'h', 'c') });
      await handle.started;
      let child = 0;
      await until(20_000, async () => {
        child = Number.parseInt(await readFile(join(dir, 'child.pid'), 'utf8').catch(() => '0'), 10);
        return child > 0;
      });
      if (name === 'byId') {
        const rows = await listProcesses(exec);
        for (let pid = child, n = 0; n < 8; n += 1) {
          const row = rows.find((r) => r.pid === pid);
          t.diagnostic(`PROBE chain ${shape} pid=${pid} ppid=${row?.ppid} hasId=${row?.line.includes(ptyId)} ${row?.line.slice(0, 90).replace(/\s+/g, ' ')}`);
          if (row === undefined) break;
          pid = row.ppid;
        }
      }
      const from = Date.now();
      const note = await stop({ host, handle, ptyId }).catch((e: unknown) => `threw ${String(e).slice(0, 200)}`);
      const stopMs = Date.now() - from;
      const isGone = child > 0 && await until(8_000, async () => !isAlive(child));
      t.diagnostic(`PROBE RESULT ${shape} ${name} child=${child} gone=${isGone} stopMs=${stopMs} ${note}`);
      if (child > 0) await killTree(child, 'win32', exec);
      await killTree(host.pid(ptyId), 'win32', exec);
      await Promise.race([handle.kill(), sleep(10_000)]);
    });
  }
}
