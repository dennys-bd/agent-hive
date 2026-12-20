import { TOKEN_CHARS } from '../github-token.js';
import { SourceNotConnectedError, SourceRateLimitError } from '../source-errors.js';

// No version here (#1242): a task's home List moves through v3, every other call is v2, so each path carries its own
const API_BASE = 'https://api.clickup.com/api';
const FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_MS = 60_000;
const MAX_RETRY_MS = 60 * 60_000;
const MS_PER_SECOND = 1000;
const UNAUTHORIZED = 401;
const TOO_MANY_REQUESTS = 429;
const NOT_FOUND = 404;
const OUT_OF_REACH = 'OAUTH_027';
// The codes of a token ClickUp refuses. Any other 401 can come with a valid token (OAUTH_027: a team it does not reach), so it never disconnects
const REFUSED_TOKEN = new Set(['OAUTH_019', 'OAUTH_021', 'OAUTH_025', 'OAUTH_077']);
const ECODE = /^[A-Z0-9_]{1,40}$/; // it enters the error's message, so the body cannot put free text there

/** Any refusal but a refused token and a rate limit (#1242): the status and ClickUp's ECODE, for a caller to word. ClickUp's own text is
 * never kept, since it can quote a task. */
export class ClickupHttpError extends Error {
  readonly status: number;
  readonly ecode?: string;
  constructor(status: number, ecode?: string) {
    super(`clickup api: HTTP ${status}${ecode === undefined ? '' : ` (${ecode})`}`);
    this.name = 'ClickupHttpError';
    this.status = status;
    this.ecode = ecode;
  }
}

export const isEcode = (err: unknown, ecode: string): boolean => err instanceof ClickupHttpError && err.ecode === ecode;
/** The task, or the Space, is deleted. */
export const isNotFound = (err: unknown): boolean => err instanceof ClickupHttpError && err.status === NOT_FOUND;
/** The connected user has no access to it. Also the answer for an id that never existed, so it never counts as lost. */
export const isOutOfReach = (err: unknown): boolean => isEcode(err, OUT_OF_REACH);

export interface ClickupFetchDeps {
  /** Where the token comes from: a team's stored one, or a candidate that is not stored yet. */
  credential: () => Promise<{ token: string } | undefined>;
  team?: string; // names the source in the not-connected error; absent while connecting
  fetch?: typeof fetch;
  now?: () => number;
}

// x-ratelimit-reset is the exact time, in unix seconds; retry-after, a flat 60, answers only when it is missing. An unreadable, zero or past
// one waits the default, so a skewed clock never makes an instant retry loop; a far one is capped, so it cannot park the source or overflow Date.
function retryAtOf(headers: Headers, now: number): string {
  const reset = headers.get('x-ratelimit-reset');
  const ms = reset === null ? Number(headers.get('retry-after')) * MS_PER_SECOND : Number(reset) * MS_PER_SECOND - now;
  const wait = ms > 0 ? Math.min(ms, MAX_RETRY_MS) : DEFAULT_RETRY_MS; // NaN > 0 is false
  return new Date(now + wait).toISOString();
}

async function ecodeOf(res: Response): Promise<string | undefined> {
  const body: unknown = await res.json().catch(() => undefined);
  const ecode = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).ECODE : undefined;
  return typeof ecode === 'string' && ECODE.test(ecode) ? ecode : undefined;
}

/** One call to ClickUp's API, and the only code that makes one (#1242): `path` carries the version, as in `/v2/user`. The token exists only
 * inside it: no message or rejection carries it, the header or the answer's text. No retry and no pacing: the source's backoff waits. */
export async function clickupFetch(path: string, init: RequestInit, deps: ClickupFetchDeps): Promise<unknown> {
  if (!path.startsWith('/')) throw new Error('clickup api path must start with /');
  const source = deps.team === undefined ? 'clickup' : `clickup:${deps.team}`;
  const cred = await deps.credential();
  if (cred === undefined) throw new SourceNotConnectedError(source);
  if (!TOKEN_CHARS.test(cred.token)) throw new Error('clickup: malformed token'); // fetch would reject the header quoting the token
  const res = await (deps.fetch ?? globalThis.fetch)(`${API_BASE}${path}`, {
    ...init,
    headers: { Authorization: cred.token, Accept: 'application/json', 'content-type': 'application/json' }, // a personal token goes bare, no Bearer
    redirect: 'manual', // the token never follows a redirect off ClickUp's host
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === TOO_MANY_REQUESTS) {
    await res.body?.cancel().catch(() => undefined); // never read: cancelling frees the connection, and a broken one must not hide the rate limit
    throw new SourceRateLimitError(retryAtOf(res.headers, (deps.now ?? Date.now)()));
  }
  if (!res.ok) {
    const ecode = await ecodeOf(res);
    if (res.status === UNAUTHORIZED && ecode !== undefined && REFUSED_TOKEN.has(ecode)) throw new SourceNotConnectedError(source);
    throw new ClickupHttpError(res.status, ecode);
  }
  const text = await res.text();
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('clickup api: invalid JSON body'); // JSON.parse's message would quote the body
  }
}
