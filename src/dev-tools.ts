// macOS's Developer Tools permission (#937): without it Gatekeeper checks every new program the workers open. The daemon asks, since the
// permission follows the responsible process, the app the daemon was started from. The switch changes the status at once, but the exemption
// starts only when that app reopens: allowed under the same process that was seen not allowed is "reopen", with no timing involved.
import type { DevToolsRecord, DevToolsStore } from './dev-tools-store.js';
import type { Logger } from './log.js';
import { devToolsCheckCommand, devToolsPaneCommand, devToolsRequestCommand, devToolsResetCommand, HIVE_APP_ID, type PlatformCommand } from './platform-commands.js';
import type { DevToolsInfo, DevToolsStatus, Exec } from './types.js';

const AUTHORIZED = 3; // EPDeveloperToolStatusAuthorized
const CHECK_TIMEOUT_MS = 5_000;

/** One answer of the check: process is "<pid>:<start time>", so a pid macOS gives out again is another process. */
export interface DevToolsReading { isAuthorized: boolean; process: string; app: { id: string; name: string } }

/** The check's JSON; undefined for anything else, and for a responsible process that is no app (the terminal quit and the daemon stayed). */
export function parseReading(stdout: string): DevToolsReading | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const { status, pid, started, name, bundle } = parsed as Record<string, unknown>;
  if (typeof status !== 'number' || typeof pid !== 'number' || typeof name !== 'string' || typeof bundle !== 'string') return undefined;
  return { isAuthorized: status === AUTHORIZED, process: `${pid}:${typeof started === 'number' ? started : ''}`, app: { id: bundle, name } };
}

export interface Observed { record: DevToolsRecord; status: Exclude<DevToolsStatus, 'unknown'> }

/** The app's record after a reading, and the status the page gets. */
export function observe(record: DevToolsRecord | undefined, reading: DevToolsReading): Observed {
  const { wasAllowed, losses, notAllowedIn } = record ?? { wasAllowed: false, losses: 0 };
  if (!reading.isAuthorized) {
    return { record: { wasAllowed: false, losses: wasAllowed ? losses + 1 : losses, notAllowedIn: reading.process }, status: 'notAllowed' };
  }
  const kept = { wasAllowed: true, losses, ...(notAllowedIn === undefined ? {} : { notAllowedIn }) };
  return { record: kept, status: notAllowedIn === reading.process ? 'reopen' : 'allowed' };
}

export interface DevToolsDeps {
  exec: Exec;
  platform: NodeJS.Platform;
  isRun: boolean; // a benchmark run's Hive: it never had the tour, so the new step would show in every run
  store: DevToolsStore;
  log: Pick<Logger, 'error'>;
}

export interface DevTools {
  isSupported: boolean;
  info(): Promise<DevToolsInfo>; // a fresh check, shared by the calls made while it runs; never rejects
  open(): Promise<void>; // puts the app in the list when it is not allowed, then opens the pane; rejects only when the pane did not open
}

type Run = (command: PlatformCommand, timeout?: number) => Promise<{ stdout: string }>;

async function openPane(current: DevToolsInfo, { run, platform, log }: Pick<DevToolsDeps, 'platform' | 'log'> & { run: Run }): Promise<void> {
  // A failed reset or request leaves the card's manual steps, which need only the pane
  const attempt = (command: PlatformCommand): Promise<unknown> =>
    run(command, CHECK_TIMEOUT_MS).catch((err: Error) => log.error(`dev tools: ${command[0]}: ${err.message}`));
  if (current.supported && current.status === 'notAllowed') {
    if (current.app.isHive) await attempt(devToolsResetCommand(platform));
    await attempt(devToolsRequestCommand(platform));
  }
  await run(devToolsPaneCommand(platform));
}

export function createDevTools({ exec, platform, isRun, store, log }: DevToolsDeps): DevTools {
  const isSupported = platform === 'darwin' && !isRun;
  let checking: Promise<DevToolsInfo> | undefined;
  let isFailing = false; // logged when the status becomes unknown, not at each poll

  const run: Run = ([file, args], timeout) => exec(file, [...args], timeout === undefined ? undefined : { timeout });

  function failed(reason: string): DevToolsInfo {
    if (!isFailing) log.error(`dev tools: not checked: ${reason}`);
    isFailing = true;
    return { supported: true, status: 'unknown' };
  }

  async function check(): Promise<DevToolsInfo> {
    try {
      const { stdout } = await run(devToolsCheckCommand(platform), CHECK_TIMEOUT_MS);
      const reading = parseReading(stdout);
      if (reading === undefined) return failed('no responsible app in the answer');
      isFailing = false;
      const { app } = reading;
      const { record, status } = observe(store.get(app.id), reading);
      store.set(app.id, record);
      return { supported: true, status, app: { ...app, isHive: app.id === HIVE_APP_ID }, losses: record.losses };
    } catch (err) {
      return failed((err as Error).message);
    }
  }

  async function info(): Promise<DevToolsInfo> {
    if (!isSupported) return { supported: false };
    checking ??= check().finally(() => { checking = undefined; });
    return checking;
  }

  return { isSupported, info, open: async () => openPane(await info(), { run, platform, log }) };
}
