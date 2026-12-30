// WSL 1: can a distro pid be matched to its Windows (pico) pid by start time and parent?
import { execFile, spawn } from 'node:child_process'; import { promisify } from 'node:util';
const run = promisify(execFile), cap = { windowsHide: true, maxBuffer: 64e6, timeout: 60000 }; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const srv = (p) => { const c = spawn('wsl.exe', ['-d', 'Debian-13', '--exec', 'sh', '-c', `node -e "require('http').createServer().listen(${p},'127.0.0.1');setTimeout(()=>process.exit(),25000)" & sleep 25`], { windowsHide: true }); c.on('error', () => {}); };
srv(45671); srv(45672); srv(45673); await sleep(4000);
const inside = (await run('wsl.exe', ['-d', 'Debian-13', '--exec', 'sh', '-c', "grep btime /proc/stat; for p in /proc/[0-9]*; do printf '%s ' \"$(cut -d' ' -f1,2,4,22 $p/stat)\"; tr '\\0' ' ' <$p/cmdline | grep -oE '4567[0-9]' | head -1; echo; done"], cap)).stdout;
console.log(inside.split('\n').filter((l) => /btime|node|MainThread/.test(l)).join('\n'));
const W = "foreach ($p in ([wmisearcher]'SELECT * FROM Win32_Process').Get()) { $c=$p['CreationDate']; $u=''; if($c){$u=[Management.ManagementDateTimeConverter]::ToDateTime($c).ToUniversalTime().Subtract([datetime]'1970-01-01').TotalSeconds}; [Console]::Out.WriteLine(('{0} ppid {1} {2} created {3} rss {4} cmd [{5}]' -f $p['ProcessId'],$p['ParentProcessId'],$p['Name'],$u,$p['WorkingSetSize'],$p['CommandLine'])) }";
const win = (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand', Buffer.from(W, 'utf16le').toString('base64')], cap)).stdout;
console.log(win.split(/\r?\n/).filter((l) => / (node|sh|sleep|init) created/.test(l)).join('\n'));
console.log((await run('netstat.exe', ['-ano', '-p', 'TCP'], cap)).stdout.split(/\r?\n/).filter((l) => l.includes(':4567')).join('\n'));
process.exit(0);
