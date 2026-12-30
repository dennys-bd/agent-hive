// An error toast as the page reports it to hive.log. Pure, no Node import: the page and the server share it.

export const UI_ERRORS_PATH = '/ui-errors';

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
