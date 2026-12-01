import { readFile } from 'node:fs/promises';
import { arch, hostname, release, userInfo } from 'node:os';
import { join } from 'node:path';
import type { Express, Request, Response } from 'express';
import { readCredentials } from './credentials.js';
import { maskPaths } from './home-log.js';
import { LOG_FILE, type Logger } from './log.js';
import { type KnownNames, maskNames, type NamedComb, type NamedState, type ReportName, reportNames } from './report-mask.js';
import { listRepositories } from './repos/repositories.js';
import type { Config, Credentials, ReportAttachments, State } from './types.js';

export const REPORT_LOG_LINES = 200; // decision 4
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
const PACKAGE_JSON = new URL('../../package.json', import.meta.url); // from dist/src/, as DRAWIO_ROOT finds vendor/: a checkout's and the installer's root
const OS_NAME: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
// decision 4a: Darwin 20 was macOS 11 and Darwin 24 macOS 15; Darwin 25 is macOS 26, the year-numbered releases, one ahead from then on
const FIRST_MAPPED_DARWIN = 20;
const DARWIN_TO_MACOS = 9;
const YEAR_NUMBERED_DARWIN = 25;
const NO_COMB: NamedComb = { comb: { workspaces: [], sources: [] } };
const NO_STATE: NamedState = { tasks: [], activities: [], activityRecords: [] };

export interface ReportRouteDeps {
  home: string; // the Hive's home: hive.log is read from it
  version(): Promise<string>;
  os(): string;
  names(): Promise<ReportName[]>;
  platform: NodeJS.Platform; // maskPaths' platform, read at the call site (#655)
  userHome: string; // maskPaths' home
  log: Pick<Logger, 'error'>;
}

export interface OsFacts { platform: NodeJS.Platform; release: string; arch: string }

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The macOS product version of a Darwin release (#736, decision 4a), from os.release() alone: no sw_vers process. None before Darwin 20. */
export function macosVersion(darwinRelease: string): string | undefined {
  const [major, minor = '0'] = darwinRelease.split('.');
  const darwin = Number(major);
  if (!Number.isInteger(darwin) || darwin < FIRST_MAPPED_DARWIN) return undefined;
  const product = darwin < YEAR_NUMBERED_DARWIN ? darwin - DARWIN_TO_MACOS : darwin + 1;
  return `${product}.${minor}`;
}

/** The OS as the report names it (#736, decisions 4, 4a): `<name> <version> · <arch>`. */
export function osLabel({ platform, release: kernel, arch: cpu }: OsFacts): string {
  if (platform === 'darwin') {
    const product = macosVersion(kernel);
    return product === undefined ? `Darwin ${kernel} · ${cpu}` : `macOS ${product} · ${cpu}`;
  }
  return `${OS_NAME[platform] ?? platform} ${kernel} · ${cpu}`;
}

export const osFacts = (platform: NodeJS.Platform): OsFacts => ({ platform, release: release(), arch: arch() });

/** package.json's version (#736, decision 4), read on each POST /report. */
export async function appVersion(): Promise<string> {
  const manifest: unknown = JSON.parse(await readFile(PACKAGE_JSON, 'utf8'));
  return typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string' ? manifest.version : '';
}

/** Every stored account's name (#736, decision 5): GitHub logins, Claude account names, GitLab usernames, a Jira site's email and display name. */
export const accountNames = ({ github, claude, gitlab, jira }: Credentials): string[] => [
  ...Object.keys(github ?? {}),
  ...Object.keys(claude ?? {}),
  ...Object.values(gitlab ?? {}).map((account) => account.username),
  ...Object.values(jira ?? {}).flatMap((site) => [site.email, ...(site.displayName === undefined ? [] : [site.displayName])]),
];

// userInfo throws for a uid with no passwd entry (a container's): there is no name to mask then
const userName = (): string => {
  try {
    return userInfo().username;
  } catch {
    return '';
  }
};

/** This machine's user and host (#736): the host whole and without its domain, since a line may carry either. */
export function machineNames(): Pick<KnownNames, 'user' | 'machines'> {
  const host = hostname();
  return { user: userName(), machines: [host, host.split('.')[0] ?? host] };
}

export interface LiveNamesDeps {
  live(): { config: Pick<Config, 'comb' | 'gitlabHosts'>; state: State } | undefined; // undefined in setup mode
  machineFor: Parameters<typeof listRepositories>[2];
  credentialsEnv?: NodeJS.ProcessEnv;
  ghLogin(): Promise<string>; // gh's own login, '' with none
  machine(): Pick<KnownNames, 'user' | 'machines'>;
}

/** The names POST /report masks (#736, decision 5), gathered on each request so a workspace or an account added since is masked too. The
 * service hosts are the saved self-hosted GitLab hosts, the stored GitLab accounts' hosts (known in setup mode too) and the Jira sites. */
export async function liveNames(deps: LiveNamesDeps): Promise<ReportName[]> {
  const live = deps.live();
  const [refs, credentials, ghLogin] = await Promise.all([
    live === undefined ? [] : listRepositories(live.config, live.state, deps.machineFor),
    readCredentials(deps.credentialsEnv),
    deps.ghLogin(),
  ]);
  const known: KnownNames = {
    repositories: refs.map((r) => r.repository),
    accounts: [...accountNames(credentials), ghLogin],
    hosts: [...new Set([...(live?.config.gitlabHosts ?? []), ...Object.keys(credentials.gitlab ?? {}), ...Object.keys(credentials.jira ?? {})])],
    ...deps.machine(),
  };
  return reportNames(live?.config ?? NO_COMB, live?.state ?? NO_STATE, known);
}

// The last REPORT_LOG_LINES lines of hive.log; none while it was never written
async function logTail(path: string): Promise<string[]> {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter((line) => line !== '').slice(-REPORT_LOG_LINES);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

// The error first, then the log, in one maskNames call: one alias table, numbered in the report's order (decision 4)
async function attachments(error: string | undefined, deps: ReportRouteDeps): Promise<ReportAttachments> {
  const [version, names, lines] = await Promise.all([deps.version(), deps.names(), logTail(join(deps.home, LOG_FILE))]);
  const texts = [...(error === undefined ? [] : [error]), ...lines].map((text) => maskPaths(text, deps.platform, deps.userHome));
  const masked = maskNames(texts, names);
  const log = (error === undefined ? masked : masked.slice(1)).join('\n');
  return { version, os: deps.os(), log, ...(error === undefined ? {} : { error: masked[0] }) };
}

async function answer(req: Request, res: Response, deps: ReportRouteDeps): Promise<void> {
  const error: unknown = (req.body as { error?: unknown } | undefined)?.error;
  if (error !== undefined && typeof error !== 'string') return void res.status(HTTP_BAD_REQUEST).json({ error: 'error must be a string' });
  try {
    res.json(await attachments(error, deps));
  } catch (err) {
    deps.log.error(`POST /report: ${errorMessage(err)}`);
    res.status(HTTP_SERVER_ERROR).json({ error: 'report not built' });
  }
}

/** POST /report (#736, decision 4): the report's attachments, built here so no name to mask ever reaches the page; the body's error is the
 * toast's text, masked with the log. Registered outside requireLive: setup mode reports too. */
export function registerReportRoutes(app: Express, deps: ReportRouteDeps): void {
  app.post('/report', (req: Request, res: Response) => {
    void answer(req, res, deps); // answer never rejects: every failure is its 500
  });
}
