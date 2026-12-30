// The distro side of a helper: one line in, one /proc sample out
import { readFileSync, readdirSync } from 'node:fs';
import readline from 'node:readline';
const r = (f) => { try { return readFileSync(f, 'utf8'); } catch (e) { return `ERR ${e.code}`; } };
for await (const id of readline.createInterface({ input: process.stdin })) {
  const t = performance.now(); let n = 0; const mine = [];
  for (const p of readdirSync('/proc')) { if (!/^\d+$/.test(p)) continue; n++; const s = r(`/proc/${p}/stat`); const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    if (r(`/proc/${p}/environ`).includes(`HIVE_PTY_ID=${id}\0`)) mine.push(`${p}:${/\((.*)\)/.exec(s)?.[1]} ppid ${f[1]} sid ${f[3]} tty ${f[4]} start ${f[19]} rssPages ${f[21]}`); }
  console.log(JSON.stringify({ ms: +(performance.now() - t).toFixed(2), n, mine, psi: r('/proc/pressure/memory').split('\n')[0], boot: r('/proc/sys/kernel/random/boot_id').trim() }));
}
