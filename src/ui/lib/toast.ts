// sonner's toast with error wrapped (#736, decision 2): every error toast, present and future, offers to report itself, with no monkeypatch of
// the library. Every src/ui module imports toast from here, never from sonner.
import { type Action, type ExternalToast, toast as base } from 'sonner';
import { t } from '../i18n.js';
import { openReport, type ReportPrefill } from './report-store.js';

type ToastMessage = Parameters<typeof base.error>[0];
const TIME_LENGTH = 8; // HH:MM:SS, the head of Date's toTimeString

// A title or description that is a node or a function names nothing a report can carry as text
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const prefillOf = (message: ToastMessage, data: ExternalToast | undefined): ReportPrefill =>
  ({ title: textOf(message), description: textOf(data?.description), at: new Date().toTimeString().slice(0, TIME_LENGTH) });

const reportAction = (prefill: ReportPrefill): Action => ({ label: t('report.action'), onClick: () => openReport(prefill) });

// A call's own action wins (use-decomposition-write's reopen); action: null opts out, as the report's own clipboard refusal does (decision 13)
const error = (message: ToastMessage, data?: ExternalToast): string | number =>
  base.error(message, data?.action !== undefined ? data : { ...data, action: reportAction(prefillOf(message, data)) });

export const toast: typeof base = Object.assign((...args: Parameters<typeof base>) => base(...args), base, { error });
