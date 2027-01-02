// Every pty this Hive started (#981), in <home>/pty-records.json: what still proves a process the Hive's own once its pty ended, after a restart
// too. An id, a machine, times and a branch: never a command, an environment or a path.
import { join } from 'node:path';
import { z } from 'zod';
import { createJsonStore, type JsonStore } from '../json-store.js';
import type { Logger } from '../log.js';
import type { MachineId } from '../types.js';
import { codeOf } from './folder-size.js';
import type { EndedPty, ProcessTable, PtyRole } from './types.js';

export const PTY_RECORDS_FILE = 'pty-records.json';
export const RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
const KEY = 'records'; // the store is one file per key, and this one has one file
const MALFORMED = 'malformed';

export interface PtyRecord {
  id: string;
  machine: MachineId;
  pid?: number; // the local machine's: on a distro the daemon knows only wsl.exe's
  startedAt: number; // epoch ms, as exitedAt
  exitedAt?: number; // absent: live, or the Hive crashed
  bootId?: string; // a distro's
  activityId?: string;
  role?: PtyRole;
  branch?: string; // only of an activity with a worktree of its own
}
/** What a pty runs for. */
export type PtyPlace = Pick<PtyRecord, 'activityId' | 'role' | 'branch'>;
export type StartedPty = Pick<PtyRecord, 'id' | 'machine'> & PtyPlace;

/** One start's own record: a terminal that wakes starts its id again. */
export interface PtyRecordHandle {
  pid(pid: number, startedAt: number): void; // startedAt: just before the spawn itself
  placed(at: PtyPlace): void; // once the agent's session started in its worktree
  exited(): void;
  dropped(): void; // the pty never existed
}

export interface PtyRecords {
  load(): Promise<void>; // before the first pty; never rejects
  started(pty: StartedPty): PtyRecordHandle;
  booted(machine: MachineId, bootId: string): void;
  ended(machine: MachineId): PtyRecord[]; // not live, and with no live record of the same id
  prune(machine: MachineId, table: Pick<ProcessTable, 'rows' | 'bootId'> | undefined): void; // undefined: a failed read, which only counts as a try
  retain(machines: ReadonlySet<MachineId>): void;
  isDue(machine: MachineId): boolean;
  flush(): Promise<void>; // the writes queued so far ended
}
/** What health reads and writes of them. */
export type HealthRecords = Pick<PtyRecords, 'booted' | 'ended' | 'prune' | 'isDue'>;

const RECORD = z.object({
  id: z.string().min(1), machine: z.string().min(1), pid: z.int().positive().optional(), startedAt: z.number(), exitedAt: z.number().optional(),
  bootId: z.string().optional(), activityId: z.string().optional(), role: z.enum(['session', 'terminal', 'command']).optional(), branch: z.string().optional(),
}) satisfies z.ZodType<PtyRecord>;
interface RecordsFile { records: PtyRecord[] }

// A bad entry is dropped alone: the others still prove what they prove
function parseFile(raw: unknown): RecordsFile {
  const entries = typeof raw === 'object' && raw !== null ? (raw as { records?: unknown }).records : undefined;
  if (!Array.isArray(entries)) throw new SyntaxError(MALFORMED);
  return { records: entries.flatMap((entry: unknown) => RECORD.safeParse(entry).data ?? []) };
}

/** A record as the process readers look for it. */
export const asEnded = ({ id, pid, startedAt, exitedAt }: PtyRecord): EndedPty =>
  ({ id, ...(pid === undefined || exitedAt === undefined ? {} : { span: { pid, from: startedAt, to: exitedAt } }) });

interface Held { key: symbol; isLive: boolean; record: PtyRecord }
interface Writer { save(records: () => PtyRecord[]): void; flush(): Promise<void> }

// Each change is queued whole. A failure is logged once until a write succeeds: every start would repeat it
function createWriter(store: JsonStore<RecordsFile>, log: Pick<Logger, 'warn'>): Writer {
  let isFailing = false;
  let last: Promise<void> = Promise.resolve();
  return {
    save: (records) => {
      last = store.update(KEY, () => ({ records: records() })).then(() => { isFailing = false; }, (err: unknown) => {
        if (!isFailing) log.warn(`pty records: the file was not written: ${codeOf(err)}`);
        isFailing = true;
      });
    },
    flush: () => last, // the store runs them in order, so the last one ends last
  };
}

const storeIn = (home: string): JsonStore<RecordsFile> =>
  createJsonStore<RecordsFile>({ pathOf: () => join(home, PTY_RECORDS_FILE), empty: { records: [] }, parse: parseFile, isLive: () => true, private: true });

const entryOf = (record: PtyRecord, isLive: boolean): Held => ({ key: Symbol('start'), isLive, record }); // a key per start: two may share an id

/** Whether a record that is not live goes at a good table: another boot's, or past its days with no process of it. Nothing survives a boot. */
function isOver(record: PtyRecord, table: Pick<ProcessTable, 'rows' | 'bootId'>, isOld: (record: PtyRecord) => boolean): boolean {
  if (record.bootId !== undefined && table.bootId !== undefined && record.bootId !== table.bootId) return true;
  return isOld(record) && !table.rows.some(({ ptyId, tag }) => ptyId === record.id || tag === record.id);
}

export function createPtyRecords({ home, log, now }: { home: string; log: Pick<Logger, 'warn'>; now(): number }): PtyRecords {
  const store = storeIn(home);
  const writer = createWriter(store, log);
  const triedAt = new Map<MachineId, number>();
  let held: readonly Held[] = []; // the truth; the file follows it
  const change = (next: readonly Held[]): void => {
    if (next.length === held.length && next.every((entry, i) => entry === held[i])) return;
    held = next;
    writer.save(() => held.map(({ record }) => record));
  };
  const edit = (key: symbol, to: (entry: Held) => Held): void => change(held.map((entry) => (entry.key === key ? to(entry) : entry)));
  const isOld = ({ startedAt, exitedAt }: PtyRecord): boolean => now() - (exitedAt ?? startedAt) > RECORD_TTL_MS;
  return {
    load: async () => {
      try {
        const { records } = await store.read(KEY);
        held = [...records.map((record) => entryOf(record, false)), ...held]; // a start with no exit ended at a time nobody knows
      } catch (err) {
        log.warn(`pty records: the file was not read and starts empty: ${err instanceof SyntaxError ? MALFORMED : codeOf(err)}`);
        await store.remove(KEY).catch(() => undefined); // the store reads before it writes, so a bad file would refuse every write
      }
    },
    started: (pty) => {
      const entry = entryOf({ ...pty, startedAt: now() }, true);
      change([...held, entry]);
      return {
        pid: (pid, startedAt) => edit(entry.key, (at) => ({ ...at, record: { ...at.record, pid, startedAt } })),
        placed: (place) => edit(entry.key, (at) => ({ ...at, record: { ...at.record, ...place } })),
        exited: () => edit(entry.key, (at) => (at.isLive ? { ...at, isLive: false, record: { ...at.record, exitedAt: now() } } : at)),
        dropped: () => change(held.filter(({ key }) => key !== entry.key)),
      };
    },
    booted: (machine, bootId) => change(held.map((entry) =>
      (entry.isLive && entry.record.machine === machine && entry.record.bootId === undefined ? { ...entry, record: { ...entry.record, bootId } } : entry))),
    ended: (machine) => {
      const live = new Set(held.filter(({ isLive }) => isLive).map(({ record }) => record.id));
      return held.filter(({ isLive, record }) => !isLive && record.machine === machine && !live.has(record.id)).map(({ record }) => record);
    },
    prune: (machine, table) => {
      triedAt.set(machine, now());
      if (table !== undefined) change(held.filter(({ isLive, record }) => isLive || record.machine !== machine || !isOver(record, table, isOld)));
    },
    retain: (machines) => change(held.filter(({ isLive, record }) => isLive || machines.has(record.machine) || !isOld(record))),
    isDue: (machine) => now() - (triedAt.get(machine) ?? Number.NEGATIVE_INFINITY) >= PRUNE_EVERY_MS
      && held.some(({ isLive, record }) => !isLive && record.machine === machine && isOld(record)),
    flush: () => writer.flush(),
  };
}
