import type { Logger } from '../log.js';
import type { Machine } from '../machine.js';
import { LOCAL_MACHINE } from '../types.js';
import { createLoopStats, type LoopStats } from './daemon-stats.js';
import { createDistros, type Distros } from './distro.js';
import { append } from './history.js';
import { linuxPressure } from './machine-linux.js';
import type { HealthOptions } from './options.js';
import { askedOf, createProcessTables, joined, type ProcessTables } from './processes.js';
import { type HealthOwners, ownersOn } from './pty-owners.js';
import type { HealthRecords } from './pty-records.js';
import { type CpuTicks, type EndOutcome, type EndTarget, type EventLoopDelay, type HealthPoint, type HealthSnapshot, type MachineHealth, type MachineReading, type ProcessesSnapshot, TABLE_TTL_MS } from './types.js';
import { createThread, type HealthThread, SAMPLE_MS, type StartHealthWorker } from './thread.js';

export { type HealthWorker, type StartHealthWorker, startHealthWorker } from './thread.js';

const PERCENT = 100;

export interface SamplerDeps {
  home: string; // the free disk is its volume's
  platform: NodeJS.Platform;
  startWorker: StartHealthWorker | undefined; // absent: nothing is sampled
  options(): HealthOptions;
  owners(): HealthOwners; // #978: whose each pty is, read at each table: the sampler never sees the state
  records: HealthRecords; // #981: the ptys the Hive started, as `owners` is the state's
  distros(): readonly Machine[]; // #979: the WSL distros of the saved workspaces, each once; health starts none of them
  loopStats?: () => LoopStats; // a test's; absent: the real monitor of this thread's loop
  log: Pick<Logger, 'info' | 'warn'>;
  now(): number;
}

/** not_orphan (#981): no ended pty of that machine has the id, or an activity owns it. */
export type EndAnswer = EndOutcome | 'not_orphan';

export interface Sampler {
  start(): void;
  stop(): Promise<void>;
  snapshot(): HealthSnapshot; // from memory: a request never causes a read
  processes(): Promise<ProcessesSnapshot>; // #978: a request reads a table, or gets the last one while it is fresh
  end(machine: string, target: EndTarget): Promise<EndAnswer>; // #981: ends a process without an activity, read again first
}

/** What the samples so far leave: the last one's figures, its ticks for the next difference, the history, and the cores last counted. */
interface Samples {
  machine: Omit<MachineHealth, 'platform'>;
  rss?: number;
  ticks?: CpuTicks;
  history: { cpu: HealthPoint[]; memory: HealthPoint[]; swap: HealthPoint[] };
  cores: number; // kept through a failed reading, for a distro's cpu (#979); 0 before the first
}
const NO_SAMPLES: Samples = { machine: {}, history: { cpu: [], memory: [], swap: [] }, cores: 0 };

// The first reading has nothing to differ from: the average since boot would be a wrong number for "now"
function cpuBetween(before: CpuTicks | undefined, after: CpuTicks | undefined): number | undefined {
  if (before === undefined || after === undefined || after.total <= before.total) return undefined;
  const share = (after.busy - before.busy) / (after.total - before.total);
  return Math.min(1, Math.max(0, share)) * PERCENT;
}

const withPoint = (points: HealthPoint[], at: number, value: number | undefined): HealthPoint[] => (value === undefined ? points : append(points, { at, value }));

function withReading(before: Samples, reading: MachineReading, at: number, { linuxStallLimit }: HealthOptions): Samples {
  const { cores, memory, swap, diskFree, rss, cpuTicks } = reading;
  const cpu = cpuBetween(before.ticks, cpuTicks);
  return {
    machine: { cores, cpu, memory, swap, diskFree, pressure: reading.pressure ?? linuxPressure(reading.stalled, linuxStallLimit) },
    rss, ticks: cpuTicks ?? before.ticks, cores: cores ?? before.cores,
    history: {
      cpu: withPoint(before.history.cpu, at, cpu), memory: withPoint(before.history.memory, at, memory?.used),
      swap: withPoint(before.history.swap, at, swap?.used),
    },
  };
}

// An old pressure must not stay on screen as the machine's now; what already happened stays true
const withoutReading = ({ ticks, history, cores }: Samples): Samples => ({ machine: {}, ticks, history, cores });

// The table the alert reads: one taken since pressure turned high, or so little before that the cache still served it
const tableSince = (table: ProcessesSnapshot | undefined, since: number | undefined): ProcessesSnapshot | undefined =>
  (since !== undefined && table?.at !== undefined && table.at > since - TABLE_TTL_MS ? table : undefined);

// What the alert says under high pressure (#978): who holds memory while nothing of theirs runs
function notRunningIn(table: ProcessesSnapshot | undefined, owners: () => HealthOwners): HealthSnapshot['notRunning'] {
  if (table?.at === undefined) return undefined;
  const { running } = owners();
  const activities = table.activities.filter(({ activityId }) => !running.has(activityId)).map(({ activityId, ram }) => ({ activityId, ram }));
  return { at: table.at, activities: activities.sort((a, b) => b.ram - a.ram) };
}

interface AllTables {
  read(): Promise<ProcessesSnapshot>;
  since(high: number | undefined): ProcessesSnapshot | undefined; // the tables that count since pressure turned high; undefined without the host's
}

// The host's table and the distros' (#979). Each must be recent by itself: a distro that failed is left out, and the host's alone decides a retry
function allTables(host: ProcessTables, distros: Distros): AllTables {
  return {
    read: async () => {
      const [own, others] = await Promise.all([host.read(), distros.read()]);
      return joined(own, others);
    },
    since: (high) => {
      const own = tableSince(host.latest(), high);
      return own === undefined ? undefined : joined(own, distros.latest().flatMap((table) => tableSince(table, high) ?? []));
    },
  };
}

interface Host {
  tables: ProcessTables;
  prune(): void; // takes one table when the host's records are due for it
  end(target: EndTarget): Promise<EndOutcome>;
}

// The host's processes (#978). Each reading also prunes the host's records (#981)
function hostOf(thread: HealthThread, { owners, records, platform, now }: Pick<SamplerDeps, 'owners' | 'records' | 'platform' | 'now'>): Host {
  const mine = (): HealthOwners => ownersOn(owners(), LOCAL_MACHINE);
  const tables = createProcessTables({
    ask: async (asked) => {
      const table = await thread.askTable(asked);
      records.prune(LOCAL_MACHINE, table);
      return table;
    },
    owners: mine, records: () => records.ended(LOCAL_MACHINE), platform, now,
  });
  return {
    tables,
    prune: () => { if (records.isDue(LOCAL_MACHINE)) void tables.read(); },
    end: async (target) => {
      const outcome = await thread.end(target, askedOf(mine(), records.ended(LOCAL_MACHINE)));
      tables.expire();
      return outcome;
    },
  };
}

// One end at a time (#981). Each is checked when its turn comes: one may take 20 s, and a terminal may wake in the id meanwhile
function endsOf({ owners, records, log }: Pick<SamplerDeps, 'owners' | 'records' | 'log'>, host: Host, distros: Distros): Sampler['end'] {
  let last: Promise<unknown> = Promise.resolve();
  const end = async (machine: string, target: EndTarget): Promise<EndAnswer> => {
    const has = ({ id }: { id: string }): boolean => id === target.ptyId;
    if (!records.ended(machine).some(has) || owners().ptys.some(has)) return 'not_orphan';
    const outcome = await (machine === LOCAL_MACHINE ? host.end(target) : distros.end(machine, target));
    log.info(`health: end of pid ${target.pid} on ${machine}: ${outcome}`); // a machine with a record, so never a client's own text
    return outcome;
  };
  return (machine, target) => {
    const next = last.then(() => end(machine, target));
    last = next.catch(() => undefined);
    return next;
  };
}

/** The daemon's health (#975): asks the thread for a reading every 10 s and keeps what comes of it, in this process's memory only. */
export function createSampler({ home, platform, startWorker, options, owners, records, distros: machines, loopStats = createLoopStats, log, now }: SamplerDeps): Sampler {
  let samples = NO_SAMPLES;
  let eventLoop: EventLoopDelay | undefined;
  let loop: LoopStats | undefined;
  let timer: NodeJS.Timeout | undefined;
  let isFailing = false; // logged once, until an answer comes
  let highSince: number | undefined; // #978: when pressure turned high; a table a little older than that counts too
  const thread = createThread(() => startWorker?.(home), (reading) => {
    samples = withReading(samples, reading, now(), options());
    highSince = samples.machine.pressure === 'high' ? highSince ?? now() : undefined;
    if (highSince !== undefined && tables.since(highSince) === undefined) void tables.read(); // the page is not asking: the alert needs one table
    if (isFailing) log.info('health: the sampling thread answers again');
    isFailing = false;
  }, (why) => {
    samples = withoutReading(samples);
    highSince = undefined;
    if (!isFailing) log.warn(`health: the sampling thread failed: ${why}`);
    isFailing = true;
  });
  const distros = createDistros({ machines: startWorker === undefined ? () => [] : machines, options, owners, records, cores: () => samples.cores, log, now });
  const host = hostOf(thread, { owners, records, platform, now });
  const tables = allTables(host.tables, distros);
  const sample = (): void => { thread.ask(); void distros.sample(); }; // it never rejects
  const tick = (): void => { eventLoop = loop?.take(); sample(); host.prune(); };
  return {
    start: () => {
      if (startWorker === undefined || timer !== undefined) return;
      loop = loopStats();
      sample();
      timer = setInterval(tick, SAMPLE_MS);
      timer.unref(); // health never keeps the daemon alive
    },
    stop: async () => {
      clearInterval(timer);
      timer = undefined;
      loop?.stop();
      await thread.drop();
    },
    snapshot: () => ({
      machine: { platform, ...samples.machine },
      daemon: { pid: process.pid, uptime: process.uptime(), rss: samples.rss, eventLoop },
      history: samples.history,
      notRunning: notRunningIn(tables.since(highSince), owners), distros: distros.health(),
    }),
    processes: () => tables.read(),
    end: endsOf({ owners, records, log }, host, distros),
  };
}
