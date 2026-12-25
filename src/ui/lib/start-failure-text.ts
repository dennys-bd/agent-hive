import type { FailureCause } from '../../start-failure-view.js';
import { t } from '../i18n.js';

/** The menu's line for a start that failed (#1321): the menu cuts it, so a reason comes without the window's sentence around it. */
export function causeLine(cause: FailureCause): string {
  if (cause.kind === 'reason') return t(cause.reason.key, cause.reason.values);
  if (cause.kind === 'uncoded') return cause.message;
  return t(cause.kind === 'timeout' ? 'startFailure.timeout' : 'startFailure.silent');
}
