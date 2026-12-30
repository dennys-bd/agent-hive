// sonner's toast with error wrapped (#736, decision 2): every error toast, present and future, offers to report itself, stays long enough to be
// read, can be copied and leaves a line in hive.log, with no monkeypatch of the library. Every src/ui module imports toast from here, never
// from sonner, and in this one form: `import { toast } from '…/toast'`, so the build can name the module that raised it.
import { createElement } from 'react';
import { type Action, type ExternalToast, toast as base } from 'sonner';
import type { UiError } from '../../ui-errors.js';
import { t } from '../i18n.js';
import { CopyErrorButton } from './copy-error-button.js';
import { failureOf } from './failed-requests.js';
import { openReport, type ReportPrefill } from './report-store.js';
import { reportUiError } from './ui-error-log.js';

type ToastMessage = Parameters<typeof base.error>[0];
const TIME_LENGTH = 8; // HH:MM:SS, the head of Date's toTimeString
/** An error's time on screen: sonner's own is 4 s, a success's. It pauses while hovered and while the page is hidden. */
export const ERROR_TOAST_MS = 15_000;

// A title or description that is a node or a function names nothing a report can carry as text
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const reportAction = (prefill: ReportPrefill): Action => ({ label: t('report.action'), onClick: () => openReport(prefill) });

// A detached window's page has ?window= (main.tsx). No location: node:test imports the modules that import this one
const windowKind = (): UiError['window'] => (typeof location !== 'undefined' && new URLSearchParams(location.search).has('window') ? 'detached' : 'main');

// A call's own action wins (use-decomposition-write's reopen); action: null opts out, as the report's own clipboard refusal does (decision 13).
// The same for cancel, the slot the copy button takes
function optionsOf(prefill: ReportPrefill, data: ExternalToast | undefined): ExternalToast {
  const text = [prefill.title, prefill.description].filter((part) => part !== '').join('\n');
  return {
    duration: ERROR_TOAST_MS, closeButton: true, ...data,
    ...(data?.action === undefined ? { action: reportAction(prefill) } : {}),
    ...(data?.cancel === undefined && text !== '' ? { cancel: createElement(CopyErrorButton, { text }) } : {}),
  };
}

/** The toast of one module, whose path under src/ui goes with every error it raises. The build writes the call, not a person. */
export function toastFrom(origin: string): typeof base {
  const error = (message: ToastMessage, data?: ExternalToast): string | number => {
    const now = new Date();
    const title = textOf(message);
    const description = textOf(data?.description);
    const id = base.error(message, optionsOf({ title, description, at: now.toTimeString().slice(0, TIME_LENGTH) }, data));
    const request = failureOf(title) ?? failureOf(description);
    void reportUiError({ title, description, window: windowKind(), origin, at: now.toISOString(), ...(request === undefined ? {} : { request }) });
    return id;
  };
  return Object.assign((...args: Parameters<typeof base>) => base(...args), base, { error });
}

export const toast: typeof base = toastFrom('unknown');
