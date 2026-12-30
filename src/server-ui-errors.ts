import type { Express, Request, Response } from 'express';
import { maskPaths } from './home-log.js';
import type { Logger } from './log.js';
import { maskTokens } from './report-mask.js';
import { isJsonObject } from './state-guards.js';
import { type FailedRequest, UI_ERRORS_PATH, type UiError } from './ui-errors.js';

const HTTP_BAD_REQUEST = 400;
const STATUS_MIN = 100;
const STATUS_MAX = 599;
const REQUEST_MAX = 120; // characters of the request's path a line carries
const WINDOWS: readonly unknown[] = ['main', 'detached'];
const ORIGIN = /^[\w./-]{1,120}$/;
const PATH = /^\/\S*$/; // a space would let a path read as the line's next field
const BAD_BODY = 'body must be a UI error';
const NO_TEXT = '(no text)';

export interface UiErrorRouteDeps {
  log: Pick<Logger, 'record'>;
  platform: NodeJS.Platform; // maskPaths' platform, read at the call site (#655)
  userHome: string; // maskPaths' home
}

const isIsoDate = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value; // toISOString throws for an invalid date
};

const isStatus = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= STATUS_MIN && value <= STATUS_MAX;

const isRequest = (value: unknown): value is FailedRequest => isJsonObject(value) && typeof value.path === 'string' && PATH.test(value.path) && isStatus(value.status);

const isUiError = (body: unknown): boolean =>
  isJsonObject(body) && typeof body.title === 'string' && typeof body.description === 'string' && WINDOWS.includes(body.window)
  && typeof body.origin === 'string' && ORIGIN.test(body.origin) && isIsoDate(body.at) && (body.request === undefined || isRequest(body.request));

// Two segments name the route and its id; what follows, and the query, can carry a file or the user's text. Not through maskPaths, which
// would read the whole path as one of the disk's
function requestLabel(path: string): string {
  const segments = path.split(/[?#]/, 1)[0].split('/').slice(1, 3);
  return maskTokens(`/${segments.join('/')}`).slice(0, REQUEST_MAX);
}

/** The hive.log line of an error toast. The origin comes before the text, since the logger cuts a long line at its end. */
export function uiErrorLine(error: UiError, platform: NodeJS.Platform, userHome: string): string {
  const { title, description, window, origin, at, request } = error;
  const failed = request === undefined ? '' : ` request=${requestLabel(request.path)} status=${request.status}`;
  const text = [title, description].filter((part) => part !== '').join(': ') || NO_TEXT;
  return `ui.error window=${window} from=${origin}${failed} shown=${at}: ${maskPaths(maskTokens(text), platform, userHome)}`;
}

/** POST /ui-errors: one hive.log line per error toast shown, masked here so no page can skip it. Outside requireLive: setup mode shows errors
 * too. record, not error: the line is for the file, with no echo on stderr. */
export function registerUiErrorRoutes(app: Express, { log, platform, userHome }: UiErrorRouteDeps): void {
  app.post(UI_ERRORS_PATH, (req: Request, res: Response) => {
    if (!isUiError(req.body)) return void res.status(HTTP_BAD_REQUEST).json({ error: BAD_BODY });
    log.record('error', uiErrorLine(req.body as UiError, platform, userHome));
    res.json({ ok: true });
  });
}
