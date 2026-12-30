// The error toasts' way to hive.log: POST /ui-errors, and a queue for what the daemon could not take. A restarted daemon has a new secret, so
// every open page gets 403, and the app reloads the main window only: localStorage outlives that reload and is shared by the windows of a port,
// so any of them sends what the others left. ponytail: a daemon back on another port leaves the entries on the old one's origin; main.ts would
// have to carry them over, if that loss ever matters. Nothing here raises a toast or rejects: a report about a report would loop.
import { maskTokens } from '../../report-mask.js';
import { firstLine, requestLabel, UI_ERRORS_PATH, type UiError } from '../../ui-errors.js';
import { postJson } from './api.js';

const KEY_PREFIX = 'hive.ui-error.';
const QUEUE_MAX = 200;
const TEXT_MAX = 1000; // what a hive.log line holds; a browser refuses a keepalive body over about 64 KiB
const HTTP_FORBIDDEN = 403;
const RADIX = 36;

type Outcome = 'sent' | 'dropped' | 'waiting';
let isFlushing = false;

// Masked before it is cut, or a token across the cut would leave its head
const safeText = (text: string): string => maskTokens(firstLine(text)).slice(0, TEXT_MAX);
const safeError = (error: UiError): UiError => ({
  ...error, title: safeText(error.title), description: safeText(error.description),
  ...(error.request === undefined ? {} : { request: { ...error.request, path: requestLabel(error.request.path) } }),
});
const queuedKeys = (): string[] => Object.keys(localStorage).filter((key) => key.startsWith(KEY_PREFIX)).sort();

// One key per entry, so two windows never overwrite each other's; the time first, so the keys sort by it
const keyOf = (error: UiError): string => `${KEY_PREFIX}${error.at}.${Math.random().toString(RADIX).slice(2)}`;

function enqueue(key: string, error: UiError): void {
  try {
    localStorage.setItem(key, JSON.stringify(error));
    for (const old of queuedKeys().slice(0, -QUEUE_MAX)) localStorage.removeItem(old);
  } catch {
    // storage full or off: the toast was shown, and only its line is lost
  }
}

// Out of the queue before it is sent, so another window does not send it too
function take(key: string): UiError | undefined {
  const raw = localStorage.getItem(key);
  localStorage.removeItem(key);
  try {
    const entry: unknown = JSON.parse(raw ?? 'null');
    return typeof entry === 'object' && entry !== null ? (entry as UiError) : undefined; // the server checks its fields
  } catch {
    return undefined;
  }
}

async function deliver(error: UiError): Promise<Outcome> {
  try {
    await postJson(UI_ERRORS_PATH, error, { keepalive: true });
    return 'sent';
  } catch (err) {
    const status = (err as { status?: unknown } | null)?.status;
    return typeof status === 'number' && status !== HTTP_FORBIDDEN ? 'dropped' : 'waiting'; // any other refusal would come again
  }
}

/** Sends what is waiting, oldest first, and stops at the first one that still cannot go. Never rejects. */
export async function flushUiErrors(): Promise<void> {
  if (isFlushing) return;
  isFlushing = true;
  try {
    for (const key of queuedKeys()) {
      const entry = take(key);
      if (entry === undefined || (await deliver(entry)) !== 'waiting') continue;
      enqueue(key, entry);
      return;
    }
  } catch {
    // no storage: nothing was queued
  } finally {
    isFlushing = false;
  }
}

/** Reports an error toast just shown. Never rejects. */
export async function reportUiError(error: UiError): Promise<void> {
  const safe = safeError(error);
  const outcome = await deliver(safe);
  if (outcome === 'waiting') enqueue(keyOf(safe), safe);
  if (outcome === 'sent') await flushUiErrors();
}

/** Tests only: nothing waiting. */
export function resetUiErrors(): void {
  isFlushing = false;
  for (const key of queuedKeys()) localStorage.removeItem(key);
}
