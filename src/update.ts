// The update check (#1165): the repository's latest published release on GitHub against the running version. Electron-free, every
// dependency injected, so node:test drives it with a fake fetch and mocked intervals; update-viewer.ts puts it in the viewer.
import type { UpdateState } from './types.js';

/** Once a day: enough for a desktop app, and the check at the viewer's start covers a restart. */
export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

// Decision 1 of the decomposition makes every version plain semver; the endpoint never answers a pre-release, so no suffix is read
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;
const REPOSITORY = /^github:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/;
// No token: 60 unauthenticated requests an hour per address is far above one a day, and no credential ever leaves the machine for this
const HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'agent-hive' };
// A stalled connection (a captive portal, a black-holed route) must fail the check, not leave it pending while the next ones pile up
const CHECK_TIMEOUT_MS = 15_000;
const NOT_FOUND = 404; // no published release yet: the normal state until the first publish, not an error
const NONE: UpdateState = { kind: 'none' };

export type Version = readonly [number, number, number];
export interface Repository { owner: string; name: string }
/** The part of a fetch Response the check reads. */
export interface FetchAnswer { status: number; ok: boolean; json(): Promise<unknown> }
export type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<FetchAnswer>;

export interface UpdateCheckDeps {
  fetch: Fetch;
  current: string; // app.getVersion()
  repository: Repository;
  log(line: string): void; // one hive.log line per failed check
  onChange(state: UpdateState): void; // only when the state changes
  intervalMs: number;
}

export interface UpdateCheck {
  state(): UpdateState;
  start(): Promise<void>; // checks at once, settling when that check ends, and arms the interval; a second start restarts both
  stop(): void; // clears the interval and sets none; a check in flight then sets nothing
}

export function parseVersion(tag: string): Version | undefined {
  const match = VERSION.exec(tag);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function isNewer(latest: Version, current: Version): boolean {
  const at = latest.findIndex((part, i) => part !== current[i]);
  return at !== -1 && latest[at] > current[at];
}

export function parseRepository(field: unknown): Repository | undefined {
  const match = typeof field === 'string' ? REPOSITORY.exec(field) : null;
  return match ? { owner: match[1], name: match[2] } : undefined;
}

// The URL comes from the network and main hands it to the OS: only github.com's releases of this repository, and only a URL the parser
// leaves as it is, so a `..` or an odd host spelling cannot walk out of the releases path. No userinfo; GitHub's paths ignore case, and
// its html_url may spell the repository otherwise than package.json
export function isReleaseUrl(url: unknown, { owner, name }: Repository): url is string {
  if (typeof url !== 'string' || !URL.canParse(url)) return false;
  const parsed = new URL(url);
  const releases = `/${owner}/${name}/releases/`.toLowerCase();
  return parsed.href === url && parsed.origin === 'https://github.com' && parsed.username === '' && parsed.password === '' && parsed.pathname.toLowerCase().startsWith(releases);
}

const latestUrl = ({ owner, name }: Repository): string => `https://api.github.com/repos/${owner}/${name}/releases/latest`;

// One answer's body: available when newer, undefined when equal or older; a body the check cannot read throws, and is a failed check
function availableFrom(body: unknown, current: Version, repository: Repository): UpdateState | undefined {
  const { tag_name: tag, html_url: url } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const latest = typeof tag === 'string' ? parseVersion(tag) : undefined;
  if (latest === undefined) throw new Error('the latest release\'s tag does not parse');
  if (!isReleaseUrl(url, repository)) throw new Error('the latest release\'s URL is not under the repository\'s releases');
  return isNewer(latest, current) ? { kind: 'available', version: latest.join('.'), url, downloadFailed: false } : undefined;
}

async function fetchLatest({ fetch, current, repository }: UpdateCheckDeps): Promise<UpdateState | undefined> {
  const running = parseVersion(current);
  if (running === undefined) throw new Error(`the running version does not parse: ${current}`);
  const answer = await fetch(latestUrl(repository), { headers: HEADERS, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  if (answer.status === NOT_FOUND) return undefined;
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
  return availableFrom(await answer.json(), running, repository);
}

const isSame = (a: UpdateState, b: UpdateState): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The check: a failed one logs and keeps the state, since a transient network fault must not clear a notice already shown. */
export function createUpdateCheck(deps: UpdateCheckDeps): UpdateCheck {
  let state: UpdateState = NONE;
  let timer: ReturnType<typeof setInterval> | undefined;
  let run = 0; // bumped by start and stop: an answer that lands after either belongs to a run that is over
  const set = (next: UpdateState): void => {
    if (isSame(state, next)) return;
    state = next;
    deps.onChange(next);
  };
  const check = async (of: number): Promise<void> => {
    try {
      const next = await fetchLatest(deps);
      if (of === run && next !== undefined) set(next);
    } catch (err) {
      if (of === run) deps.log(`update: ${(err as Error).message}`);
    }
  };
  return {
    state: () => state,
    start: () => {
      clearInterval(timer);
      run += 1;
      const of = run;
      timer = setInterval(() => void check(of), deps.intervalMs);
      return check(of);
    },
    stop: () => {
      clearInterval(timer);
      timer = undefined;
      run += 1;
      set(NONE);
    },
  };
}
