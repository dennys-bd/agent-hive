// The WSL distros' part of health on the main thread (#979): what each one's helper answers over the link it already has. Pids, clocks and boot
// ids belong to one machine, so each distro has a table of its own, and one that is slow or stopped costs only its own rows.
import type { Logger } from '../log.js';
import type { AskedPtys, Machine } from '../machine.js';
import { codeOf } from './folder-size.js';
import { linuxPressure } from './machine-linux.js';
import type { HealthOptions } from './options.js';
import { askedOf, createProcessTables, type ProcessTables } from './processes.js';
import type { HealthRecords } from './pty-records.js';
import { type HealthOwners, ownersOn } from './pty-owners.js';
import { type Asked, type DistroHealth, type DistroReading, END_TIMEOUT_MS, type EndOutcome, type EndTarget, type ProcessesSnapshot, type ProcessTable } from './types.js';

export const DISTRO_TIMEOUT_MS = 3_000; // the round trip was measured at about 1 ms: a route must not wait on a dead link
const TIMEOUT = 'timeout';
const FAILED = 'failed';
const NOT_CONNECTED = 'not_connected';

export interface DistrosDeps {
  machines(): readonly Machine[]; // of the saved workspaces, each once
  options(): HealthOptions;
  owners(): HealthOwners;
  records: HealthRecords; // #981
  cores(): number; // the host's, as the thread last counted them: a VM given 4 of 16 would read four times too high. 0: not counted yet
  log: Pick<Logger, 'warn'>;
  now(): number;
  limitMs?: number; // DISTRO_TIMEOUT_MS; a test's is short
  endLimitMs?: number; // END_TIMEOUT_MS; a test's is short
}

export interface Distros {
  sample(): Promise<void>; // each distro's memory and pressure, kept for health()
  read(): Promise<ProcessesSnapshot[]>; // one per distro, with no `at` for one whose table could not be read
  latest(): ProcessesSnapshot[]; // the last tables of the distros connected at the last sample
  health(): DistroHealth[] | undefined; // those distros; undefined: none
  end(machine: string, target: EndTarget): Promise<EndOutcome>; // #981: failed for one not connected, or that no workspace uses
}

type Outcome = DistroReading | typeof FAILED | typeof NOT_CONNECTED;
type Call = (asked?: AskedPtys) => Promise<Outcome>;
interface Distro {
  id: string;
  sample(): Promise<void>;
  health(): DistroHealth | undefined;
  tables(): ProcessTables;
  end(target: EndTarget): Promise<EndOutcome>;
}

// Logged once until the question that failed is answered: a table that keeps failing between samples that answer is one failure. The memory's is
// logged beside a table's, which nobody may ask for again; a table's beside the memory's says nothing new. Never the error's message, which may
// hold what the distro wrote
function callTo(machine: Machine, { log, limitMs = DISTRO_TIMEOUT_MS }: DistrosDeps): Call {
  const failing = new Set<'memory' | 'table'>();
  return async (asked) => {
    const question = asked === undefined ? 'memory' : 'table';
    const signal = AbortSignal.timeout(limitMs);
    try {
      const reading = await machine.health?.(asked, { signal });
      if (reading === undefined) failing.clear(); // its helper ended: what the next one fails is new
      failing.delete(question);
      return reading ?? NOT_CONNECTED;
    } catch (err) {
      if (!failing.has(question) && !failing.has('memory')) {
        log.warn(`health: ${machine.id} did not answer: ${signal.aborted ? TIMEOUT : codeOf(err)}`);
        failing.add(question);
      }
      return FAILED;
    }
  };
}

// The VM's clock drifts from Windows': with the time of arrival, and each start moved as much, the cache, the cpu and a command's elapsed time use one clock
function onHostClock(table: ProcessTable, at: number, cores: number): ProcessTable {
  const moved = at - table.at;
  return { ...table, at, cores, rows: table.rows.map((row) => ({ ...row, startedAt: row.startedAt + moved })) };
}

function healthOf(machine: string, { memory, stalled }: DistroReading, { linuxStallLimit }: HealthOptions): DistroHealth {
  const pressure = linuxPressure(stalled, linuxStallLimit);
  return { machine, ...(memory === undefined ? {} : { memory }), ...(pressure === undefined ? {} : { pressure }) };
}

// A terminal that woke has a record per start: its id crosses once
const idsOf = ({ ptys, ended }: Asked): AskedPtys => ({ ptyIds: ptys.map(({ id }) => id), endedIds: [...new Set(ended.map(({ id }) => id))] });

function createDistro(machine: Machine, deps: DistrosDeps): Distro {
  const { id } = machine;
  const call = callTo(machine, deps);
  const ask = async (asked: Asked): Promise<ProcessTable | undefined> => {
    const outcome = await call(idsOf(asked));
    if (outcome === NOT_CONNECTED) return undefined; // no try at its records: they wait for it
    const table = outcome === FAILED || outcome.table === undefined ? undefined : onHostClock(outcome.table, deps.now(), deps.cores());
    deps.records.prune(id, table);
    return table;
  };
  const newTables = (): ProcessTables => createProcessTables({
    ask, owners: () => ownersOn(deps.owners(), id), records: () => deps.records.ended(id), platform: 'linux', machine: id, now: deps.now,
  });
  let tables = newTables();
  let health: DistroHealth | undefined; // undefined: not connected at the last sample
  return {
    id,
    end: async (target) => {
      try {
        const asked = idsOf(askedOf(ownersOn(deps.owners(), id), deps.records.ended(id)));
        return (await machine.endProcess?.(target, asked, { signal: AbortSignal.timeout(deps.endLimitMs ?? END_TIMEOUT_MS) })) ?? FAILED;
      } catch {
        return FAILED; // the sampler logs every outcome; the message may hold what the distro wrote
      } finally {
        tables.expire();
      }
    },
    health: () => health,
    tables: () => tables,
    sample: async () => {
      const outcome = await call();
      if (outcome === NOT_CONNECTED) tables = newTables(); // what it ran before is not what runs when it comes back
      health = outcome === NOT_CONNECTED ? undefined : outcome === FAILED ? { machine: id } : healthOf(id, outcome, deps.options());
      if (outcome === NOT_CONNECTED || outcome === FAILED) return;
      if (outcome.bootId !== undefined) deps.records.booted(id, outcome.bootId);
      if (deps.records.isDue(id)) void tables.read(); // #981: at most one a day, to prune its records
    },
  };
}

/** The distros of the saved workspaces, as far as their helpers are connected (#979). It starts none: a distro's machine answers nothing then. */
export function createDistros(deps: DistrosDeps): Distros {
  const known = new Map<string, Distro>();
  const distroOf = (machine: Machine): Distro => {
    const distro = known.get(machine.id) ?? createDistro(machine, deps);
    known.set(machine.id, distro);
    return distro;
  };
  const all = (): Distro[] => deps.machines().map(distroOf);
  return {
    end: async (machine, target) => (await all().find(({ id }) => id === machine)?.end(target)) ?? FAILED,
    sample: async () => { await Promise.all(all().map((distro) => distro.sample())); },
    read: () => Promise.all(all().map((distro) => distro.tables().read())),
    latest: () => all().filter((distro) => distro.health() !== undefined).flatMap((distro) => distro.tables().latest() ?? []),
    health: () => {
      const listed = all().flatMap((distro) => distro.health() ?? []);
      return listed.length === 0 ? undefined : listed;
    },
  };
}
