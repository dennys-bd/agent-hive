// The health the monitor reads (#975): GET /health's wire types, which the page imports, and what the worker thread and its readers exchange.
// No import here: the page's own TypeScript project reads this file.

export type Pressure = 'normal' | 'high';

/** One point of a chart. at: epoch in ms. */
export interface HealthPoint { at: number; value: number }

/** Bytes. */
export interface Usage { used: number; total: number }

/** ms over the last window. */
export interface EventLoopDelay { mean: number; p99: number }

export interface MachineHealth {
  platform: string; // process.platform; the page words it
  cores?: number; // logical cores
  cpu?: number; // 0 to 100, of the whole machine, over the last interval
  memory?: Usage;
  swap?: Usage;
  diskFree?: number; // bytes, on the volume of the Hive's home
  pressure?: Pressure; // absent: the system reports none, or the read failed
}

export interface DaemonHealth {
  pid: number;
  uptime: number; // seconds
  rss?: number; // bytes
  eventLoop?: EventLoopDelay;
}

/** GET /health. An absent field is a figure not read. */
export interface HealthSnapshot {
  machine: MachineHealth;
  daemon: DaemonHealth;
  history: { cpu: HealthPoint[]; memory: HealthPoint[]; swap?: HealthPoint[] }; // oldest first, at most 180 each; memory and swap in bytes used. swap (#984): the daemon always sends it
  notRunning?: { at: number; activities: { activityId: string; ram: number }[] }; // #978: only while pressure is high; largest first
  distros?: DistroHealth[]; // #979: each connected WSL distro; absent when none is
}

/** A connected WSL distro (#979). An absent figure was not read. On WSL 2 they are the VM's, so two distros answer the same ones: never add them
 *  to each other, nor to the machine's, which already holds them. On WSL 1 they are the Windows machine's. */
export interface DistroHealth { machine: string; memory?: Usage; pressure?: Pressure } // machine: 'wsl:<distro>'

/** GET /health/worktrees (#982): the .hive/worktrees folders of every workspace, summed. */
export interface WorktreesSize {
  size?: number; // bytes on disk; absent until the first measure ends, and when that measure read no folder
  measuredAt?: number; // epoch in ms, when the last measure ended; absent until the first one does
  unread: string[]; // workspaces whose folder could not be read, or took too long
  notRunning: string[]; // workspaces whose distro is not running, or has no helper running
}

/** What the thread posts for its one folder (#982). code: the error's (EACCES…), never its message, which holds the path. */
export type FolderReading = { size: number } | { code: string };

/** Summed over the cores, since boot. */
export interface CpuTicks { busy: number; total: number }

/** One reading, as the worker posts it. An absent field is a read that failed or that this system lacks. */
export interface MachineReading {
  cores?: number;
  cpuTicks?: CpuTicks;
  rss?: number;
  diskFree?: number;
  memory?: Usage;
  swap?: Usage;
  pressure?: Pressure; // a system that has a word of its own
  stalled?: number; // Linux: PSI's some avg60, a percentage; the main thread turns it into a word
}

/** What a system's own reader answers. */
export type SystemReading = Pick<MachineReading, 'memory' | 'swap' | 'pressure' | 'stalled'>;

export interface CoreTimes { times: { user: number; nice: number; sys: number; idle: number; irq: number } }

/** What the readers read through: the worker's real one, or a test's recorded text, so every lane runs every system's reader. */
export interface MachineIo {
  exec(file: string, args: string[], opts: { env: Record<string, string>; timeout: number }): Promise<{ stdout: string }>;
  readText(path: string): Promise<string>;
  cpus(): CoreTimes[];
  totalmem(): number;
  freemem(): number;
  rss(): number;
  diskFree(): Promise<number>;
  highMemory(): boolean; // Windows: whether its high-memory notification is set. Throws without the native library
  pageFiles(): Usage[]; // Windows: one per page file, in bytes. Throws as highMemory does
}

// The process table (#978): GET /health/processes' wire types, then what the threads exchange.

export const TABLE_TTL_MS = 3_000; // the page asks every 5 s: each of its requests gets a new table
export const TABLE_IDLE_MS = 30_000; // with no request for this long the PowerShell ends, and an older table is no cpu baseline
export const END_TIMEOUT_MS = 20_000; // #981: a whole end, on the host or in a distro: two tables of up to 5 s on macOS or one of 15 s on Windows, and the grace
export const PORTS_TTL_MS = 10_000; // #980: the ports are read with a table, and kept this long by whoever reads it

export type PtyRole = 'session' | 'terminal' | 'command';

export interface ProcessEntry {
  pid: number;
  startedAt: number; // epoch ms
  name: string;
  ptyId: string;
  role: PtyRole; // of its pty
  isChild: boolean; // false: the session's agent, the terminal's shell or the command itself
  cpu?: number; // 0 to 100 of the whole machine; absent in a first table
  ram: number; // resident bytes
  ports?: number[]; // #980: the TCP ports it listens on, on any address, ascending; absent: none, or not read
}

export interface ActivityProcesses {
  activityId: string;
  cpu?: number; // the sum of its rows'; absent when no row has one
  ram: number;
  processes: ProcessEntry[]; // a pty's own process before its children, then by start
}

/** A distro whose table is in the answer (#979). */
export interface DistroTable { machine: string; at: number; bootId: string } // machine: 'wsl:<distro>'

/** A process left by a pty that ended, which no activity holds any more (#981). */
export interface OrphanEntry {
  machine: string; // 'local' or 'wsl:<distro>'
  bootId?: string; // a distro's, sent back to end it
  pid: number;
  startKey: string; // sent back to end it: with the pid, the identity
  startedAt: number;
  name: string;
  ptyId: string;
  role?: PtyRole; // of the pty that left it; absent when no activity held it
  cpu?: number;
  ram: number;
  isProven: boolean; // false: the route refuses to end it
  why: 'ended' | 'worktreeGone';
  endedAt?: number; // epoch ms of its pty's exit; absent after a crash of the Hive
  branch?: string; // with worktreeGone
}
/** isPartial: on Windows only a pty's direct children can be found, and none after a crash (#981). */
export interface Orphans { processes: OrphanEntry[]; isPartial: boolean } // largest ram first

/** GET /health/processes. */
export interface ProcessesSnapshot {
  at?: number; // epoch ms of the host's table; absent: it could not be read
  ram?: number; // the Hive's total resident bytes, each distro in `distros` included; absent without the host's, since a part would read as the whole
  activities: ActivityProcesses[]; // only those with a process
  distros?: DistroTable[]; // #979: absent when none was read
  orphans: Orphans; // #981: every machine's together
}

/** A pty to look for. root: the pid of its wrapper, when the daemon knows it. */
export interface PtyRef { id: string; root?: number }

/** A pty that ended (#981). span: Windows only, and only with a recorded exit: what its direct children are found by. */
export interface EndedPty { id: string; span?: { pid: number; from: number; to: number } }

/** What a table looks for (#981): the ptys an activity holds, then those that ended. */
export interface Asked { ptys: PtyRef[]; ended: EndedPty[] }

/** A process to end (#981), as its entry in the list named it. bootId: a distro's. */
export interface EndTarget { pid: number; startKey: string; ptyId: string; bootId?: string }
export const END_OUTCOMES = ['ended', 'gone', 'unproven', 'failed'] as const;
export type EndOutcome = (typeof END_OUTCOMES)[number];

/** A row that crosses between the threads: a process of a pty asked about. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  startKey: string; // the system's own text for the start: with the pid, it identifies the process
  startedAt: number;
  name: string;
  cpuMs: number; // used since it started
  ram: number;
  ptyId: string;
  tag?: string; // #981: its own HIVE_PTY_ID, when it is one asked about: off Windows, what proves the process
  ports?: number[]; // #980: the TCP ports it listens on, ascending, each once; absent: none, or not read
}

/** ram: the Hive's total, the daemon and what it started included. bootId: a distro's always has it (#979); the host's has none. */
export interface ProcessTable { at: number; cores: number; ram: number; rows: ProcessRow[]; bootId?: string }

/** What a distro's helper answers (#979). stalled: PSI's some avg60, absent on WSL 1 and on a kernel without PSI. bootId (#981): in every answer
 *  that could read it, for the records of the ptys running there. */
export interface DistroReading { memory?: Usage; stalled?: number; bootId?: string; table?: ProcessTable } // no table: not asked for, or not read

export type HealthQuestion = { kind: 'machine' } | ({ kind: 'processes' } & Asked) | ({ kind: 'end'; target: EndTarget } & Asked);
export type HealthAnswer = { kind: 'machine'; reading: MachineReading } | { kind: 'processes'; table?: ProcessTable } | { kind: 'end'; outcome: EndOutcome }; // no table: the read failed

/** One process as a reader sees it; never posted. isForeign: it shows a HIVE_PTY_ID nobody asked about (#981), whose value stays in the reader. Its
 *  ports come after the table (#980). */
export interface RawProcess extends Omit<ProcessRow, 'ptyId' | 'ports'> { isForeign?: true }

/** What the process readers read through: the worker's real one, or a test's recorded text. */
export interface ProcessIo {
  exec(file: string, args: string[], opts: { env: Record<string, string>; timeout: number; maxBuffer: number }): Promise<{ stdout: string }>;
  listProc(): string[]; // /proc's pids
  readProc(path: string): string | undefined; // undefined: gone, or not ours to read
  readLink(path: string): string | undefined; // as readProc
  listFds(pid: number): string[]; // #980: the names in /proc/<pid>/fd; empty: gone, or not ours to read
  winTable(): Promise<string>; // the resident PowerShell's reply
  msysTags(): Promise<string>; // rejects without Git
  cores(): number;
  now(): number;
}

/** The part of it that reads Linux's /proc: all a distro's helper has (#979). */
export type ProcIo = Pick<ProcessIo, 'listProc' | 'readProc' | 'readLink' | 'listFds' | 'cores' | 'now'>;
