// Main loop delay while a worker thread samples: /proc on Linux, a child per sample elsewhere
import { Worker, isMainThread, parentPort } from 'node:worker_threads'; import { monitorEventLoopDelay } from 'node:perf_hooks'; import { readFileSync, readdirSync } from 'node:fs'; import { execFile, spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const L = process.platform === 'linux';
const proc = () => { let n = 0; for (const p of readdirSync('/proc')) if (/^\d+$/.test(p)) try { n += readFileSync(`/proc/${p}/stat`, 'utf8').split(' ').length; } catch {} return n; };
const child = () => new Promise((r) => execFile(L ? 'true' : process.platform === 'win32' ? 'netstat.exe' : '/bin/ps', L ? [] : process.platform === 'win32' ? ['-ano', '-p', 'TCP'] : ['-axo', 'pid=,ppid=,lstart=,rss=,time='], { windowsHide: true }, () => r()));
if (!isMainThread) { parentPort.on('message', async (m) => { for (let i = 0; i < 20; i++) { if (m === 'proc') proc(); else await child(); await new Promise((r) => setTimeout(r, 50)); } parentPort.postMessage('done'); }); }
else { const pad = L ? Array.from({ length: 300 }, () => spawn('sleep', ['60'], { stdio: 'ignore' })) : []; const b = Array.from({ length: 300 }, () => Buffer.alloc(1 << 20, 1)); const w = new Worker(fileURLToPath(import.meta.url)); await new Promise((r) => setTimeout(r, 1500));
  const h = monitorEventLoopDelay({ resolution: 1 }); const show = (n) => { console.log(n, 'p99', (h.percentile(99) / 1e6).toFixed(2), 'max', (h.max / 1e6).toFixed(2), 'ms'); h.reset(); }; h.enable();
  await new Promise((r) => setTimeout(r, 1500)); show('idle');
  const ask = (m) => new Promise((r) => { w.once('message', r); w.postMessage(m); });
  if (L) { for (let i = 0; i < 20; i++) { proc(); await new Promise((r) => setTimeout(r, 50)); } show('/proc on the main loop'); await ask('proc'); show('/proc in a worker'); }
  for (let i = 0; i < 20; i++) { await child(); await new Promise((r) => setTimeout(r, 50)); } show('child from the main loop'); await ask('child'); show('child from a worker'); for (const p of pad) p.kill(); console.log(b.length, 'MB held'); process.exit(0); }
