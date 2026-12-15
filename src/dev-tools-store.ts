// What the daemon remembers of the Developer Tools permission (#937), per responsible app: whether it was ever given, how many times it was
// lost, and the process last seen without it. In the home, so a restart of the daemon alone still reads "reopen" and a loss is counted once.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomically } from './daemon-files.js';
import type { Logger } from './log.js';

export const DEV_TOOLS_FILE = 'dev-tools.json';

/** notAllowedIn: "<pid>:<start time>" of the responsible process last seen not allowed. */
export interface DevToolsRecord { wasAllowed: boolean; losses: number; notAllowedIn?: string }

export interface DevToolsStore {
  get(appId: string): DevToolsRecord | undefined;
  set(appId: string, record: DevToolsRecord): void;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function isRecord(value: unknown): value is DevToolsRecord {
  if (!isObject(value)) return false;
  const { wasAllowed, losses, notAllowedIn } = value;
  return typeof wasAllowed === 'boolean' && Number.isInteger(losses) && (losses as number) >= 0 && (notAllowedIn === undefined || typeof notAllowedIn === 'string');
}

// A missing, unreadable or broken file is an empty history: the next check writes it again
function readRecords(path: string): ReadonlyMap<string, DevToolsRecord> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return new Map(Object.entries(isObject(parsed) ? parsed : {}).filter((entry): entry is [string, DevToolsRecord] => isRecord(entry[1])));
  } catch {
    return new Map();
  }
}

const isSame = (a: DevToolsRecord | undefined, b: DevToolsRecord): boolean =>
  a !== undefined && a.wasAllowed === b.wasAllowed && a.losses === b.losses && a.notAllowedIn === b.notAllowedIn;

/** The file is read once. The page polls the check, so only a record that changed is written; a failed write keeps it in memory. */
export function createDevToolsStore(home: string, log: Pick<Logger, 'error'>): DevToolsStore {
  const path = join(home, DEV_TOOLS_FILE);
  let records = readRecords(path);
  return {
    get: (appId) => records.get(appId),
    set: (appId, record) => {
      if (isSame(records.get(appId), record)) return;
      records = new Map([...records, [appId, record]]);
      try {
        writeAtomically(path, `${JSON.stringify(Object.fromEntries(records))}\n`);
      } catch (err) {
        log.error(`dev tools: ${DEV_TOOLS_FILE} not written: ${(err as Error).message}`);
      }
    },
  };
}
