// An error toast as the page reports it to hive.log. Pure, no Node import: the page and the server share it.
import { maskTokens } from './report-mask.js';

export const UI_ERRORS_PATH = '/ui-errors';
const REQUEST_MAX = 120; // characters of the request's path a report carries

/** The request whose refusal the toast shows. */
export interface FailedRequest { path: string; status: number }

/** One error toast shown. A title or a description that is not text is ''. origin: the module under src/ui that raised it, `unknown` when no
 * build stamped it. at: ISO, when it was shown, since a report can arrive long after. */
export interface UiError {
  title: string;
  description: string;
  window: 'main' | 'detached';
  origin: string;
  at: string;
  request?: FailedRequest;
}

// Both below run on the page, before a report is sent or stored, and again on the server, so no client can skip them

/** All a report keeps of a text: a failed setup's or teardown's output follows the first line, and is never logged (#299, #654). */
export const firstLine = (text: string): string => text.split(/[\r\n]/, 1)[0] ?? '';

/** All a report keeps of a request's path. Two segments name the route and its id; what follows, and the query, can carry a file or the user's
 * text. Not through maskPaths, which would read the whole path as one of the disk's. */
export function requestLabel(path: string): string {
  const segments = (path.split(/[?#]/, 1)[0] ?? '').split('/').slice(1, 3);
  return maskTokens(`/${segments.join('/')}`).slice(0, REQUEST_MAX);
}
