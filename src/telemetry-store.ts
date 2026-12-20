import { closeSync, existsSync, openSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Logger } from './log.js';
import { migrate, restrict } from './read-model/db.js';
import { inTransaction } from './read-model/sql.js';
import type { TelemetryDelivery, TelemetryEntry, TelemetryPage } from './types.js';

// telemetry.sqlite (#761): every event telemetry wrote, with the exact JSON the request carries and what became of it. An event is stored before it
// can be sent, so what Settings and `hive telemetry show` print is what left. Bounded in rows and in days, unlike usage.sqlite.

export const TELEMETRY_DB = 'telemetry.sqlite';
export const MAX_ROWS = 10_000;
export const MAX_AGE_DAYS = 90;
export const MAX_UNSENT_DAYS = 7;
export const PAGE_SIZE = 50;
const FILE_MODE = 0o600;
const DAY_MS = 86_400_000;

// One entry per version, as the usage store's: appended, never edited. AUTOINCREMENT: a page's cursor never names a newer row
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE events (row INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, payload TEXT NOT NULL,
    delivery TEXT NOT NULL DEFAULT 'pending', attempted_at INTEGER);
  CREATE INDEX events_pending ON events (row) WHERE delivery = 'pending';`,
];
const SELECT_ENTRY = 'SELECT row, created_at, delivery, payload FROM events';

export interface StoredEvent { uuid: string; payload: string }
/** Every method may throw as sqlite does: telemetry.ts turns itself off on the first failure. */
export interface TelemetryStore {
  add(event: StoredEvent): void;
  pending(limit: number): StoredEvent[]; // oldest first
  pendingCount(): number;
  attempt(uuids: readonly string[]): void; // before their request leaves
  settle(uuids: readonly string[], delivery: Exclude<TelemetryDelivery, 'pending'>): void; // only rows still pending: an opt-out's unconfirmed stays
  drop(): void; // an opt-out: what never left is deleted, what left without an answer is unconfirmed
  count(): number;
  page(before?: number): TelemetryPage; // newest first
  clear(): void;
  close(): void;
}

const entryOf = (row: Record<string, unknown>): TelemetryEntry =>
  ({ createdAt: new Date(Number(row.created_at)).toISOString(), delivery: row.delivery as TelemetryDelivery, payload: String(row.payload) });

function trimmer(db: DatabaseSync, now: () => number): () => void {
  const old = db.prepare("DELETE FROM events WHERE created_at < ? OR (created_at < ? AND delivery = 'pending' AND attempted_at IS NULL)");
  const extra = db.prepare(`DELETE FROM events WHERE row <= (SELECT row FROM events ORDER BY row DESC LIMIT 1 OFFSET ${MAX_ROWS})`);
  return () => {
    old.run(now() - MAX_AGE_DAYS * DAY_MS, now() - MAX_UNSENT_DAYS * DAY_MS);
    extra.run();
  };
}

function pageOf(db: DatabaseSync, before: number): TelemetryPage {
  const rows = db.prepare(`${SELECT_ENTRY} WHERE row < ? ORDER BY row DESC LIMIT ?`).all(before, PAGE_SIZE + 1);
  const shown = rows.slice(0, PAGE_SIZE);
  return { entries: shown.map(entryOf), ...(rows.length > PAGE_SIZE ? { before: Number(shown.at(-1)?.row) } : {}) };
}

// Empties the -wal, where a deleted row stays readable. False while a reader holds it: sqlite says so in the row it answers, not with an error
const emptyWal = (db: DatabaseSync): boolean => db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy === 0;

function storeOf(db: DatabaseSync, now: () => number): TelemetryStore {
  const insert = db.prepare('INSERT INTO events (uuid, created_at, payload) VALUES (?, ?, ?)');
  const pending = db.prepare("SELECT uuid, payload FROM events WHERE delivery = 'pending' ORDER BY row LIMIT ?");
  const pendingCount = db.prepare("SELECT count(*) AS n FROM events WHERE delivery = 'pending'");
  const count = db.prepare('SELECT count(*) AS n FROM events');
  const attempted = db.prepare('UPDATE events SET attempted_at = coalesce(attempted_at, ?) WHERE uuid = ?');
  const settled = db.prepare("UPDATE events SET delivery = ? WHERE uuid = ? AND delivery = 'pending'");
  const trim = trimmer(db, now);
  trim();
  return {
    add: ({ uuid, payload }) => {
      insert.run(uuid, now(), payload);
      trim();
    },
    pending: (limit) => pending.all(limit).map((row) => ({ uuid: String(row.uuid), payload: String(row.payload) })),
    pendingCount: () => Number(pendingCount.get()?.n),
    attempt: (uuids) => inTransaction(db, () => { for (const uuid of uuids) attempted.run(now(), uuid); }),
    settle: (uuids, delivery) => inTransaction(db, () => { for (const uuid of uuids) settled.run(delivery, uuid); }),
    drop: () => {
      inTransaction(db, () => {
        db.exec("DELETE FROM events WHERE delivery = 'pending' AND attempted_at IS NULL");
        db.exec("UPDATE events SET delivery = 'unconfirmed' WHERE delivery = 'pending'");
      });
      emptyWal(db); // best effort: an opt-out does not fail for a reader
    },
    count: () => Number(count.get()?.n),
    page: (before = Number.MAX_SAFE_INTEGER) => pageOf(db, before),
    // secure_delete zeroes the rows, so a deleted history is not left readable in the files; tried first, so a reader fails it with the rows still there
    clear: () => {
      const isFree = emptyWal(db);
      if (isFree) db.exec('DELETE FROM events');
      if (!isFree || !emptyWal(db)) throw new Error('the history is being read, so its file was not emptied');
    },
    close: () => db.close(),
  };
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Opens telemetry.sqlite in `home`, creating it on first use. Never rejects: undefined, with one hive.log line, for a file it cannot open, which
 * is left as it is. With no record of what is sent, nothing is sent. */
export async function openTelemetryStore(home: string, log: Pick<Logger, 'error'>, now: () => number = Date.now): Promise<TelemetryStore | undefined> {
  const path = join(home, TELEMETRY_DB);
  let db: DatabaseSync | undefined;
  try {
    const { DatabaseSync: Database } = await import('node:sqlite');
    closeSync(openSync(path, 'a', FILE_MODE)); // owner-only before sqlite creates it
    db = new Database(path);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON');
    migrate(db, MIGRATIONS, 'telemetry store');
    restrict(path);
    return storeOf(db, now);
  } catch (err) {
    db?.close();
    log.error(`telemetry: ${TELEMETRY_DB} not opened, nothing is sent: ${errorText(err)}`);
    return undefined;
  }
}

/** Whether this home has a history: a blocked daemon opens the store to show one, and never creates it. */
export const hasTelemetryStore = (home: string): boolean => existsSync(join(home, TELEMETRY_DB));

/** Deletes the history of a daemon that has it closed. */
export function removeTelemetryStore(home: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(home, `${TELEMETRY_DB}${suffix}`), { force: true });
}

/** Every stored event, oldest first, for `hive telemetry show`: read-only beside a running daemon, and [] with no file. Throws when it cannot be read. */
export async function readTelemetry(home: string): Promise<TelemetryEntry[]> {
  if (!hasTelemetryStore(home)) return [];
  const { DatabaseSync: Database } = await import('node:sqlite');
  const db = new Database(join(home, TELEMETRY_DB), { readOnly: true });
  try {
    return db.prepare(`${SELECT_ENTRY} ORDER BY row`).all().map(entryOf);
  } finally {
    db.close();
  }
}
