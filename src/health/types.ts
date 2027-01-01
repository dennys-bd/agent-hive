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
  history: { cpu: HealthPoint[]; memory: HealthPoint[] }; // oldest first, at most 180 each; memory in bytes used
}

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
