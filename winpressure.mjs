// When does Windows' own low-memory notification fire? Fills memory in children, 1 GB each, for at most 80 s
import { spawn } from 'node:child_process'; import os from 'node:os'; import { readFileSync } from 'node:fs';
const src = readFileSync('probe.mjs', 'utf8'); const PINVOKE = /const PINVOKE = `([\s\S]*?)`;/.exec(src)[1];
const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`${PINVOKE}\n$pa=New-Object Diagnostics.PerformanceCounter('Memory','Available MBytes');$pi_=New-Object Diagnostics.PerformanceCounter('Memory','Pages Input/sec');$pc=New-Object Diagnostics.PerformanceCounter('Memory','% Committed Bytes In Use');while($true){[Console]::Out.WriteLine("low=$(Q $low) high=$(Q $high) avail=$($pa.NextValue()) pagesIn=$([int]$pi_.NextValue()) commit%=$([int]$pc.NextValue())");[Threading.Thread]::Sleep(500)}`, 'utf16le').toString('base64')]);
let last = '', seen = ''; c.stdout.on('data', (d) => { last = String(d).trim().split('\n').at(-1).trim(); const s = last.slice(0, 12); if (s !== seen) { seen = s; console.log('CHANGE', last, 'os.freemem MB', os.freemem() >> 20); } }); c.stderr.on('data', (d) => process.stdout.write(d));
const kids = []; const t0 = Date.now();
await new Promise((r) => setTimeout(r, 5000));
while (Date.now() - t0 < 70000 && kids.length < 40) { const k = spawn(process.execPath, ['-e', 'const b=Buffer.alloc(2**30,1);setInterval(()=>{for(let i=0;i<b.length;i+=4096)b[i]++},200)'], { stdio: 'ignore' }); k.on('error', () => {}); kids.push(k); await new Promise((r) => setTimeout(r, 2000)); console.log(kids.length, 'GB', last, '| os.freemem MB', Math.round(os.freemem()/2**20), '| kids alive', kids.filter((x)=>x.exitCode===null).length); if (/commit%=(9[0-9]|100)/.test(last)) break; }
await new Promise((r) => setTimeout(r, 6000)); console.log('end', last);
for (const k of kids) k.kill(); await new Promise((r) => setTimeout(r, 3000)); console.log('freed', last); c.kill(); process.exit(0);
