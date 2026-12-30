// Throwaway probe for #630: cost and content of each health read. node probe.mjs
import { execFile, spawn } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync, writeFileSync, existsSync } from 'node:fs';
import { readFile, readdir, readlink, statfs } from 'node:fs/promises';
import os from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
const run = promisify(execFile);
const P = process.platform;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const head = (t) => log(`\n## ${t}`);
const tryRead = (f) => { try { return readFileSync(f, 'utf8').trim(); } catch (e) { return `ERR ${e.code}`; } };
const q = (a, p) => a.toSorted((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
async function bench(name, fn, n = 10) {
  const wall = [], block = [], cpu = []; let out, err;
  await fn().catch(() => {}); // warm
  for (let i = 0; i < n; i++) {
    const c0 = process.cpuUsage(); const t0 = performance.now();
    let p; try { p = fn(); } catch (e) { p = Promise.reject(e); }
    block.push(performance.now() - t0);
    try { out = await p; } catch (e) { err = e; }
    wall.push(performance.now() - t0);
    const c = process.cpuUsage(c0); cpu.push((c.user + c.system) / 1000);
  }
  const f = (x) => x.toFixed(2);
  log(`${name}: wall p50 ${f(q(wall, .5))} max ${f(q(wall, 1))} ms | sync block p50 ${f(q(block, .5))} max ${f(q(block, 1))} | own cpu p50 ${f(q(cpu, .5))} ms${err ? ` | FAILED ${String(err.message).slice(0, 200)}` : ''}${out?.stdout !== undefined ? ` | ${out.stdout.length} bytes` : ''}`);
  return out;
}
const ex = (f, a, o = {}) => () => run(f, a, { maxBuffer: 64e6, windowsHide: true, timeout: 60000, env: { ...process.env, LC_ALL: 'C' }, ...o });

async function common() {
  head('machine');
  log(P, os.release(), os.arch(), `${os.cpus().length} cpus`, `${(os.totalmem() / 2 ** 30).toFixed(1)} GB`, 'node', process.version);
  head('node built-ins');
  await bench('os.cpus()', async () => os.cpus());
  await bench('os.freemem()+totalmem()', async () => os.freemem() + os.totalmem());
  await bench('fs.statfs(home)', () => statfs(os.homedir()));
  const s = await statfs(os.homedir()); log('statfs free GB', (s.bavail * s.bsize / 2 ** 30).toFixed(1), 'os.freemem GB', (os.freemem() / 2 ** 30).toFixed(2));
  const a = os.cpus(); await sleep(1000); const b = os.cpus();
  const sum = (c) => c.reduce((t, { times }) => t + Object.values(times).reduce((x, y) => x + y, 0), 0), idle = (c) => c.reduce((t, { times }) => t + times.idle, 0);
  log('cpu busy % over 1 s', (100 * (1 - (idle(b) - idle(a)) / (sum(b) - sum(a)))).toFixed(1));
}

async function tree() { // a pty root, a child in its session, a detached one; then the root dies
  head('pty tree and orphans');
  let pty; try { pty = (await import('node-pty')).default; } catch (e) { log('no node-pty', e.message.slice(0, 200)); return; }
  const id = `probe-${Date.now()}`;
  const js = `const {spawn}=require('child_process');const s=(d)=>spawn(process.execPath,['-e','setTimeout(()=>{},60000)//'+(d?'DETACHED':'SAME')],{detached:d,stdio:'ignore'});const a=s(false),b=s(true);require('fs').writeFileSync(process.argv[1],JSON.stringify({root:process.pid,same:a.pid,detached:b.pid}));process.on('SIGHUP',()=>process.exit(0));setTimeout(()=>{},60000)`;
  const file = `${os.tmpdir()}/${id}.json`;
  const term = pty.spawn(process.execPath, ['-e', js, file], { cwd: os.homedir(), env: { ...process.env, HIVE_PTY_ID: id } });
  term.onData(() => {});
  await sleep(3000);
  const pids = JSON.parse(readFileSync(file, 'utf8'));
  log('node-pty pid', term.pid, 'tree', JSON.stringify(pids));
  const show = async (when) => {
    log(`-- ${when}`);
    for (const [k, pid] of Object.entries(pids)) {
      if (P === 'linux') { const st = tryRead(`/proc/${pid}/stat`); const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
        const env = tryRead(`/proc/${pid}/environ`).includes(`HIVE_PTY_ID=${id}`);
        log(k, st.startsWith('ERR') ? st : { ppid: f[1], pgrp: f[2], sid: f[3], tty: f[4], starttime: f[19], envHasPtyId: env });
      } else if (P === 'darwin') { const r = await run('ps', ['-o', 'ppid=,pgid=,sess=,tty=,lstart=', '-p', pid], { env: { LC_ALL: 'C' } }).then((x) => x.stdout.trim(), () => 'gone');
        const e = await run('ps', ['-Eww', '-o', 'command=', '-p', pid]).then((x) => x.stdout.includes(`HIVE_PTY_ID=${id}`), () => false); log(k, r, 'env has pty id', e);
      } else { const r = await run('powershell.exe', ['-NoProfile', '-Command', `([wmisearcher]'SELECT ParentProcessId, CreationDate FROM Win32_Process WHERE ProcessId=${pid}').Get() | % { $_['ParentProcessId'].ToString() + ' ' + $_['CreationDate'] }`]).then((x) => x.stdout.trim() || 'gone', (e) => e.message); log(k, r); }
    }
  };
  await show('root alive'); 
  term.kill(); await sleep(2500);
  await show('after pty.kill()');
  for (const p of Object.values(pids)) try { process.kill(p, 'SIGKILL'); } catch {}
}

async function darwin() {
  head('darwin reads');
  log((await bench('sysctl level+swap', ex('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage']))).stdout.trim());
  await bench('vm_stat', ex('/usr/bin/vm_stat', []));
  await bench('memory_pressure -Q', ex('/usr/bin/memory_pressure', ['-Q']));
  const cols = 'pid=,ppid=,pgid=,tty=,lstart=,rss=,time=,comm=';
  const all = await bench('ps all', ex('/bin/ps', ['-axo', cols]));
  log('processes', all.stdout.split('\n').length);
  const mine = (await run('/usr/bin/pgrep', ['-u', String(process.getuid())])).stdout.trim().split('\n').slice(0, 60).join(',');
  await bench('ps -p 60 pids', ex('/bin/ps', ['-o', cols, '-p', mine]));
  await bench('ps all with env (-E)', ex('/bin/ps', ['-axEwwo', 'pid=,command=']));
  await bench('ps identity of 1 pid', ex('/bin/ps', ['-o', 'pid=,lstart=', '-p', String(process.pid)]));
  await bench('lsof LISTEN all', ex('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-FpPn']));
  await bench('lsof LISTEN 60 pids', () => ex('/usr/sbin/lsof', ['-nP', '-a', '-p', mine, '-iTCP', '-sTCP:LISTEN', '-FpPn'])().catch((e) => ({ stdout: e.stdout ?? '' })));
  await bench('netstat -anv tcp', ex('/usr/sbin/netstat', ['-anv', '-p', 'tcp']));
  await bench('top -l1 footprint', ex('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem', '-n', '1000']), 3);
}

const isPid = (n) => /^\d+$/.test(n);
function procSync() { return readdirSync('/proc').filter(isPid).flatMap((p) => { try { const s = readFileSync(`/proc/${p}/stat`, 'utf8'); const f = s.slice(s.lastIndexOf(')') + 2).split(' '); return [{ pid: +p, ppid: +f[1], sid: +f[3], ticks: +f[11] + +f[12], start: f[19], rss: +f[21] }]; } catch { return []; } }); }
async function procAsync() { const r = await Promise.all((await readdir('/proc')).filter(isPid).map((p) => readFile(`/proc/${p}/stat`, 'utf8').catch(() => ''))); return r; }
function inodes() { const m = new Map(); for (const f of ['tcp', 'tcp6']) for (const l of (tryRead(`/proc/net/${f}`)).split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[3] === '0A') m.set(c[9], parseInt(c[1].split(':')[1], 16)); } return m; }
function portsOf(pids) { const m = inodes(); const out = []; for (const p of pids) { let fds = []; try { fds = readdirSync(`/proc/${p}/fd`); } catch { continue; } for (const fd of fds) try { const l = readlinkSync(`/proc/${p}/fd/${fd}`); const i = /^socket:\[(\d+)\]$/.exec(l)?.[1]; if (i && m.has(i)) out.push([p, m.get(i)]); } catch {} } return out; }
async function linux() {
  head('linux reads');
  log('osrelease', tryRead('/proc/sys/kernel/osrelease'), '| boot_id', tryRead('/proc/sys/kernel/random/boot_id'), '| btime', /btime (\d+)/.exec(tryRead('/proc/stat'))?.[1], '| uptime', tryRead('/proc/uptime'), '| CLK_TCK', (await run('getconf', ['CLK_TCK'])).stdout.trim());
  log('PSI memory:', tryRead('/proc/pressure/memory').replace('\n', ' / '));
  log('meminfo:', tryRead('/proc/meminfo').split('\n').filter((l) => /^(MemTotal|MemFree|MemAvailable|SwapTotal|SwapFree|Committed_AS|CommitLimit)/.test(l)).map((l) => l.replace(/\s+/g, ' ')).join('; '));
  await bench('read PSI+meminfo+stat', async () => [tryRead('/proc/pressure/memory'), tryRead('/proc/meminfo'), tryRead('/proc/stat')]);
  // pad the table to a desktop's size
  const pad = Array.from({ length: 300 }, () => spawn('sleep', ['120'], { stdio: 'ignore' })); await sleep(500);
  const r = await bench('/proc/*/stat sync', async () => procSync()); log('processes', r.length, 'self', JSON.stringify(r.find((x) => x.pid === process.pid)));
  await bench('/proc/*/stat async', procAsync);
  await bench('ps all', ex('ps', ['-eo', 'pid=,ppid=,sid=,lstart=,rss=,times=,comm=']));
  await bench('smaps_rollup PSS, own 60 pids', async () => pad.slice(0, 60).map((c) => tryRead(`/proc/${c.pid}/smaps_rollup`).length));
  log('smaps_rollup self', tryRead('/proc/self/smaps_rollup').split('\n').filter((l) => /^(Rss|Pss):/.test(l)).join(' ').replace(/\s+/g, ' '));
  const srv = (await import('node:net')).createServer().listen(0, '127.0.0.1'); await sleep(100); const port = srv.address().port;
  await bench('ports of 60 pids from /proc', async () => portsOf([process.pid, ...pad.slice(0, 59).map((c) => c.pid)]));
  log('own listener', port, 'found by /proc:', JSON.stringify(portsOf([process.pid])), '| /proc/net/tcp lines', tryRead('/proc/net/tcp').split('\n').length);
  await bench('ports of every pid from /proc', async () => portsOf(readdirSync('/proc').filter(isPid)));
  await bench('ss -Hltnp', ex('ss', ['-Hltnp']));
  log('ss sees it:', await run('ss', ['-Hltnp']).then((x) => x.stdout.includes(`:${port}`), (e) => e.message.slice(0, 200)));
  await bench('environ of every pid', async () => readdirSync('/proc').filter(isPid).map((p) => tryRead(`/proc/${p}/environ`).length));
  srv.close(); for (const c of pad) c.kill('SIGKILL');
}

const ps = (s) => ex('powershell.exe', ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand', Buffer.from(s, 'utf16le').toString('base64')]);
const WMI = `foreach ($p in ([wmisearcher]'SELECT ProcessId, ParentProcessId, CreationDate, KernelModeTime, UserModeTime, WorkingSetSize, PrivatePageCount, Name FROM Win32_Process').Get()) { [Console]::Out.WriteLine(('{0} {1} {2} {3} {4} {5} {6} {7}' -f $p['ProcessId'],$p['ParentProcessId'],$p['CreationDate'],$p['KernelModeTime'],$p['UserModeTime'],$p['WorkingSetSize'],$p['PrivatePageCount'],$p['Name'])) }`;
// kernel32 through reflection: no Add-Type, so no csc.exe
const PINVOKE = `$ab=[AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'H'),'Run');$tb=$ab.DefineDynamicModule('H').DefineType('K','Public,Class');
function D($n,$r,$a){$m=$tb.DefinePInvokeMethod($n,'kernel32.dll','Public,Static,PinvokeImpl','Standard',$r,$a,'Winapi','Auto');$m.SetImplementationFlags('PreserveSig')}
D 'CreateMemoryResourceNotification' ([IntPtr]) @([int]); D 'QueryMemoryResourceNotification' ([bool]) @([IntPtr],[int].MakeByRefType());$K=$tb.CreateType();
$low=$K::CreateMemoryResourceNotification(0);$high=$K::CreateMemoryResourceNotification(1);function Q($h){$s=0;[void]$K::QueryMemoryResourceNotification($h,[ref]$s);$s}`;
const OSMEM = `$o=([wmisearcher]'SELECT TotalVisibleMemorySize,FreePhysicalMemory,TotalVirtualMemorySize,FreeVirtualMemory FROM Win32_OperatingSystem').Get()|%{$_}; $pf=([wmisearcher]'SELECT AllocatedBaseSize,CurrentUsage FROM Win32_PageFileUsage').Get()|%{$_};`;
async function win32() {
  head('win32 one-shot reads (each a new powershell.exe unless named)');
  await bench('powershell.exe exit 0', ps('exit 0'), 8);
  const t = await bench('Win32_Process full row', ps(WMI), 8); log('processes', t.stdout.trim().split('\n').length); log(t.stdout.split('\n').filter((l) => /node|vmmem/i.test(l)).slice(0, 4).join('\n'));
  const m = await bench('low-memory notification, reflection', ps(`${PINVOKE}\n"low=$(Q $low) high=$(Q $high)"`), 8); log(m?.stdout?.trim());
  await bench('low-memory notification, Add-Type', ps(`Add-Type -Namespace A -Name B -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr CreateMemoryResourceNotification(int t);'; [A.B]::CreateMemoryResourceNotification(0)`), 5);
  const o = await bench('Win32_OperatingSystem + PageFileUsage', ps(`${OSMEM} "$($o['TotalVisibleMemorySize']) $($o['FreePhysicalMemory']) $($o['TotalVirtualMemorySize']) $($o['FreeVirtualMemory']) pagefile $($pf.AllocatedBaseSize) $($pf.CurrentUsage)"`), 8); log(o?.stdout?.trim());
  const n = await bench('netstat -ano -p TCP', ex('netstat.exe', ['-ano', '-p', 'TCP'])); log(n.stdout.split('\n').filter((l) => /0\.0\.0\.0:0/.test(l)).slice(0, 2).join('\n'));
  await bench('netstat -ano (all)', ex('netstat.exe', ['-ano']));
  await bench('Get-NetTCPConnection', ps('Get-NetTCPConnection -State Listen | Out-Null'), 4);
  await bench('tasklist', ex('tasklist.exe', ['/FO', 'CSV', '/NH']), 5);
  head('win32 one long-lived powershell.exe, a line in per sample');
  const script = `[void][Console]::Out;${PINVOKE}
while ($null -ne ($l=[Console]::In.ReadLine())) { $w=[Diagnostics.Stopwatch]::StartNew(); $me=[Diagnostics.Process]::GetCurrentProcess(); $c0=$me.TotalProcessorTime.TotalMilliseconds
 if ($l -eq 'low') { $r="low=$(Q $low) high=$(Q $high)" }
 elseif ($l -eq 'mem') { ${OSMEM} $r="commit free KB $($o['FreeVirtualMemory']) pagefile MB $($pf.CurrentUsage)" }
 elseif ($l -eq 'proc') { $n=0; $sb=New-Object Text.StringBuilder; foreach ($p in ([wmisearcher]'SELECT ProcessId, ParentProcessId, CreationDate, KernelModeTime, UserModeTime, WorkingSetSize, PrivatePageCount, Name FROM Win32_Process').Get()) { $n++; [void]$sb.AppendFormat('{0} {1} {2} {3} {4} {5} {6} {7}|',$p['ProcessId'],$p['ParentProcessId'],$p['CreationDate'],$p['KernelModeTime'],$p['UserModeTime'],$p['WorkingSetSize'],$p['PrivatePageCount'],$p['Name']) }; $r="rows=$n" }
 elseif ($l -eq 'port') { $x=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners(); $r="listeners=$($x.Count) (no pid)" }
 $me.Refresh(); [Console]::Out.WriteLine("$l $([math]::Round($w.Elapsed.TotalMilliseconds,2)) ms cpu $([math]::Round($me.TotalProcessorTime.TotalMilliseconds-$c0,1)) ms ws MB $([int]($me.WorkingSet64/1MB)) private MB $([int]($me.PrivateMemorySize64/1MB)) $r") }`;
  const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true });
  c.stdout.on('data', (d) => process.stdout.write(d)); c.stderr.on('data', (d) => process.stderr.write(d)); c.on('error', () => {}); c.stdin.on('error', () => {});
  await sleep(3000);
  for (const l of ['low', 'low', 'low', 'mem', 'mem', 'mem', 'mem', 'proc', 'proc', 'proc', 'proc', 'proc', 'port', 'port']) { c.stdin.write(`${l}\r\n`); await sleep(1500); }
  c.stdin.end(); await sleep(500); c.kill();
}

async function loop() {
  head('event loop while sampling (300 MB heap held, 20 samples)');
  const ballast = Array.from({ length: 300 }, () => Buffer.alloc(1 << 20, 1)); // resident, as a busy daemon's
  const h = monitorEventLoopDelay({ resolution: 1 }); h.enable(); await sleep(2000);
  log(`idle p99 ${(h.percentile(99) / 1e6).toFixed(2)} max ${(h.max / 1e6).toFixed(2)} ms`); h.reset();
  const one = P === 'darwin' ? ex('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,tty=,lstart=,rss=,time=,comm=']) : P === 'win32' ? ex('netstat.exe', ['-ano', '-p', 'TCP']) : ex('ps', ['-eo', 'pid=,ppid=,sid=,lstart=,rss=,times=,comm=']);
  for (let i = 0; i < 20; i++) { const { stdout } = await one(); stdout.split('\n').map((l) => l.trim().split(/\s+/)); await sleep(50); }
  log(`one child per sample p99 ${(h.percentile(99) / 1e6).toFixed(2)} max ${(h.max / 1e6).toFixed(2)} ms`); h.disable(); return ballast.length;
}

await common();
await ({ darwin, linux, win32 }[P])();
await loop();
await tree();
process.exit(0);
