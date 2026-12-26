import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexRateLimits, readCodexPlanLimits } from '../../src/agents/codex-limits.js';
import { type Machine, MachineError, type MachineFs } from '../../src/machine.js';
import type { RateLimits } from '../../src/types.js';
import { CHILD, DAY, NOW, OTHER, SESSION, sessionMeta, tokenCount, TWO_TURNS, writeRollout } from '../codex-rollouts.js';
import { fakeWsl, machineWith, statsOf } from '../fake-machine.js';
import { tempDir } from '../temp-dir.js';

const NOW_S = Math.floor(NOW / 1000);
const AHEAD = NOW_S + 86_400;
const planWindow = (minutes: number, percent: number, resetsAt = AHEAD): Record<string, unknown> => ({ used_percent: percent, window_minutes: minutes, resets_at: resetsAt });
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const free = (percent: number): unknown => ({ limit_id: 'codex', primary: planWindow(43_200, percent), secondary: null, plan_type: 'free' });
const now = (): Date => new Date(NOW);
// the local machine, its CODEX_HOME at `home`
const read = (home: string): Promise<RateLimits> => readCodexPlanLimits(machineWith({ codexHome: home }), now);

test('parseCodexRateLimits keys a window by its duration: the free plan\'s 43200 minutes is thirty_day, 300 and 10080 five_hour and seven_day (#929)', () => {
  const now = new Date(NOW);
  assert.deepEqual(parseCodexRateLimits(free(40), now), { at: now.toISOString(), windows: { thirty_day: { usedPercent: 40, resetsAt: iso(AHEAD) } } });
  assert.deepEqual(parseCodexRateLimits({ primary: planWindow(300, 12.5), secondary: planWindow(10_080, 130) }, now)?.windows, {
    five_hour: { usedPercent: 12.5, resetsAt: iso(AHEAD) }, seven_day: { usedPercent: 100, resetsAt: iso(AHEAD) },
  }, 'a percent past 100 is clamped');
});

test('parseCodexRateLimits drops an unknown duration, a negative percent, a non-integer reset; keeps a past one; nothing left is no reading (#929, #557)', () => {
  const now = new Date(NOW);
  for (const primary of [planWindow(60, 10), planWindow(300, -1), planWindow(300, 10, NOW_S + 0.5), { window_minutes: 300, resets_at: AHEAD }, null, 'x']) {
    assert.equal(parseCodexRateLimits({ primary, secondary: null }, now), undefined, JSON.stringify(primary));
  }
  assert.deepEqual(parseCodexRateLimits({ primary: planWindow(300, 10, NOW_S - 1), secondary: null }, now)?.windows, {
    five_hour: { usedPercent: 10, resetsAt: iso(NOW_S - 1) },
  }, 'a past reset is still the account\'s window: nothing used since it (#557)');
  assert.equal(parseCodexRateLimits(null, now), undefined);
  assert.deepEqual(Object.keys(parseCodexRateLimits({ primary: planWindow(60, 10), secondary: planWindow(10_080, 5) }, now)?.windows ?? {}), ['seven_day']);
});

test('readCodexPlanLimits rejects with its reason, naming no path: no rollout, none of the newest 5 with rate_limits, only unknown windows (#557)', async (t) => {
  await assert.rejects(read(await tempDir(t, 'codex-')), { message: 'no Codex rollout found' });
  const silent = await tempDir(t, 'codex-');
  await writeRollout(silent, DAY, SESSION, TWO_TURNS); // no token_count at all
  await assert.rejects(read(silent), { message: 'none of the newest 5 rollouts carries rate_limits' });
  const unknown = await tempDir(t, 'codex-');
  await writeRollout(unknown, DAY, SESSION, [tokenCount('2026-10-12T09:00:00.000Z', { primary: planWindow(60, 10), secondary: null })]);
  await assert.rejects(read(unknown), { message: 'rate_limits carries no known window' });
});

test('readCodexPlanLimits: a newest rollout whose windows are all past is a reading, its past resetsAt kept (#557)', async (t) => {
  const home = await tempDir(t, 'codex-');
  const past = NOW_S - 3600;
  await writeRollout(home, DAY, SESSION, [tokenCount('2026-10-12T09:00:00.000Z', { primary: planWindow(43_200, 46, past), secondary: null, plan_type: 'free' })]);
  assert.deepEqual(await read(home), { at: new Date(NOW).toISOString(), windows: { thirty_day: { usedPercent: 46, resetsAt: iso(past) } } });
});

test('readCodexPlanLimits reads the newest date folder\'s newest rollout at its last rate_limits; a newest rollout without any hands over to the next (#929)', async (t) => {
  const home = await tempDir(t, 'codex-');
  await writeRollout(home, '2026/10/11', OTHER, [tokenCount('2026-10-11T09:00:00.000Z', free(90))]);
  await writeRollout(home, DAY, CHILD, [tokenCount('2026-10-12T09:00:00.000Z', free(10)), tokenCount('2026-10-12T09:05:00.000Z', free(12))], NOW - 60_000);
  assert.equal((await read(home))?.windows.thirty_day?.usedPercent, 12, 'the newer folder, its last line');
  await writeRollout(home, DAY, SESSION, [sessionMeta(SESSION), ...TWO_TURNS.slice(1)], NOW); // the newest, with no token_count yet
  assert.equal((await read(home))?.windows.thirty_day?.usedPercent, 12, 'the next rollout\'s');
});

const FOLDER = '/home/u/.codex/sessions/2026/10/12';
const NEWEST = `${FOLDER}/rollout-b.jsonl`;
const OLDER = `${FOLDER}/rollout-a.jsonl`;
const TWO_ROLLOUTS = { [OLDER]: [tokenCount('2026-10-12T08:00:00.000Z', free(20))], [NEWEST]: [tokenCount('2026-10-12T09:00:00.000Z', free(30))] };
const gone = (): never => { throw new MachineError('the link closed', { code: MachineError.UNAVAILABLE, reason: 'link_closed' }); };

// A distro holding `files` only, in memory, so its POSIX paths read the same on every lane; the last one listed is the newest. env: {}, so
// the CODEX_HOME the test runner sets is not the distro's. onStat and onOpen see a file before it answers and may throw
function codexDistro(files: Readonly<Record<string, readonly string[]>>, { onStat, onFolder, onOpen }: { onStat?: () => void; onFolder?: () => void; onOpen?: (path: string) => void } = {}): { machine: Machine; opened: string[] } {
  const opened: string[] = [];
  const paths = Object.keys(files);
  const isFile = (path: string): boolean => paths.includes(path);
  const under = (folder: string): string[] => paths.filter((path) => path.startsWith(`${folder}/`));
  const readdir = async (folder: string): Promise<unknown[]> => {
    const names = new Set(under(folder).map((path) => path.slice(folder.length + 1).split('/')[0]));
    return [...names].map((name) => ({ name, isFile: () => isFile(`${folder}/${name}`), isDirectory: () => !isFile(`${folder}/${name}`) }));
  };
  const lstat = async (path: string): Promise<unknown> => {
    if (!isFile(path)) {
      onFolder?.();
      return statsOf('folder');
    }
    onStat?.();
    return { ...statsOf('file'), mtimeMs: paths.indexOf(path) };
  };
  async function* readLines(path: string): AsyncGenerator<string> {
    opened.push(path);
    onOpen?.(path);
    yield* files[path];
  }
  const fs: Partial<MachineFs> = { readdir: readdir as unknown as MachineFs['readdir'], lstat: lstat as unknown as MachineFs['lstat'], readLines };
  return { machine: fakeWsl('Ubuntu', { env: {}, fs, info: { platform: 'linux', homedir: '/home/u' } }), opened };
}

test('readCodexPlanLimits reads a distro\'s newest rollout through its machine, under its own home (#1334)', async () => {
  const { machine, opened } = codexDistro(TWO_ROLLOUTS);
  assert.deepEqual(await readCodexPlanLimits(machine, now), { at: new Date(NOW).toISOString(), windows: { thirty_day: { usedPercent: 30, resetsAt: iso(AHEAD) } } });
  assert.deepEqual(opened, [NEWEST]);
});

test('a machine that goes away while a rollout or its time is read ends the reading: the next call would wake it (#1334)', async () => {
  const reading = codexDistro(TWO_ROLLOUTS, { onOpen: gone });
  await assert.rejects(readCodexPlanLimits(reading.machine, now), { code: MachineError.UNAVAILABLE });
  assert.deepEqual(reading.opened, [NEWEST], 'no other rollout is tried');
  const listing = codexDistro(TWO_ROLLOUTS, { onStat: gone });
  await assert.rejects(readCodexPlanLimits(listing.machine, now), { code: MachineError.UNAVAILABLE });
  assert.deepEqual(listing.opened, []);
  let folders = 0;
  const older = '/home/u/.codex/sessions/2026/10/11/rollout-c.jsonl';
  const dated = codexDistro({ [older]: TWO_ROLLOUTS[OLDER], ...TWO_ROLLOUTS }, { onFolder: () => { folders += 1; gone(); } });
  await assert.rejects(readCodexPlanLimits(dated.machine, now), { code: MachineError.UNAVAILABLE });
  assert.equal(folders, 1, 'the older folder is not asked');
});

test('a rollout that cannot be read for another reason is skipped, and one whose time cannot be read is still tried (#929)', async () => {
  const unread = codexDistro(TWO_ROLLOUTS, { onOpen: (path) => { if (path === NEWEST) throw new MachineError('EACCES', { code: 'EACCES' }); } });
  assert.equal((await readCodexPlanLimits(unread.machine, now)).windows.thirty_day?.usedPercent, 20);
  const untimed = codexDistro({ [NEWEST]: TWO_ROLLOUTS[NEWEST] }, { onStat: () => { throw new MachineError('EACCES', { code: 'EACCES' }); } });
  assert.equal((await readCodexPlanLimits(untimed.machine, now)).windows.thirty_day?.usedPercent, 30);
});
