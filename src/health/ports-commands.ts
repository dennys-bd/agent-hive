// The listening ports of the systems that need a command for them (#980): netstat, and lsof on a macOS whose netstat shows no pid. Each parser is a
// function of the output alone, so every lane tests them all.
import { netstatCommand } from '../platform-commands.js';
import { linuxPorts, type PidPort, type PidPorts, portsByPid, type ReadPorts } from './ports.js';
import type { ProcessIo } from './types.js';

export const PORTS_TIMEOUT_MS = 2_000; // measured at 3 to 31 ms; the table waits for it
const OPTIONS = { env: { LC_ALL: 'C' }, timeout: PORTS_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 };
const DARWIN_NETSTAT = '/usr/sbin/netstat';
const LSOF = '/usr/sbin/lsof';
const PID_COLUMN = 'process:pid';
const ANY_PEER: ReadonlySet<string> = new Set(['0.0.0.0:0', '[::]:0']);

const wordsOf = (line: string): string[] => line.trim().split(/\s+/);
const numberAfter = (text: string, mark: string): number => Number(text.slice(text.lastIndexOf(mark) + 1));

/** Undefined: this macOS shows no pid there. The columns are no documented format, so process:pid is found by its name, and counted from the line's
 *  end: a process's name may hold spaces, and nothing after it does. */
export function parseDarwinNetstat(stdout: string): PidPorts | undefined {
  const lines = stdout.split('\n');
  const names = wordsOf(lines.find((line) => line.startsWith('Proto')) ?? '');
  const column = names.lastIndexOf(PID_COLUMN);
  if (column === -1) return undefined;
  const fromEnd = column - names.length;
  return portsByPid(lines.flatMap((line): PidPort[] => {
    const words = wordsOf(line);
    return words[5] === 'LISTEN' ? [[numberAfter(words.at(fromEnd) ?? '', ':'), numberAfter(words[3], '.')]] : [];
  }));
}

/** -F's lines: p opens a process, and each n is an address it listens on. */
export function parseLsof(stdout: string): PidPorts {
  let pid = Number.NaN;
  return portsByPid(stdout.split('\n').flatMap((line): PidPort[] => {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    return line.startsWith('n') ? [[pid, numberAfter(line, ':')]] : [];
  }));
}

/** The state is translated, and may be more than one word: a listener is a line whose peer is any address, and its pid is the last word. */
export function parseWin32Netstat(stdout: string): PidPorts {
  return portsByPid(stdout.split('\n').flatMap((line): PidPort[] => {
    const words = wordsOf(line);
    return words[0] === 'TCP' && ANY_PEER.has(words[2]) ? [[Number(words.at(-1)), numberAfter(words[1], ':')]] : [];
  }));
}

const darwinPorts = (io: ProcessIo): ReadPorts => async () => {
  const found = await io.exec(DARWIN_NETSTAT, ['-anv', '-p', 'tcp'], OPTIONS).then(({ stdout }) => parseDarwinNetstat(stdout), () => undefined);
  return found ?? parseLsof((await io.exec(LSOF, ['-nP', '-iTCP', '-sTCP:LISTEN', '-FpPn'], OPTIONS)).stdout);
};

const win32Ports = (io: ProcessIo): ReadPorts => async () => {
  const [file, args] = netstatCommand();
  return parseWin32Netstat((await io.exec(file, [...args], OPTIONS)).stdout);
};

const READERS: Partial<Record<NodeJS.Platform, (io: ProcessIo) => ReadPorts>> = { darwin: darwinPorts, linux: linuxPorts, win32: win32Ports };

/** What reads the ports on `platform`; nothing on a system with no reader. */
export const portsOn = (platform: NodeJS.Platform, io: ProcessIo): ReadPorts => READERS[platform]?.(io) ?? (async () => new Map());
