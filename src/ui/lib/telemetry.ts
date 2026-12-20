// What the tour's question and the Settings card share (#761). Pure, so node:test imports it.
import type { TelemetryBlock, TelemetryStatus } from '../../types.js';
import { currentLanguage } from '../i18n.js';
import { REPORT_REPOSITORY } from './report-text.js';

/** What keeps this Hive from ever sending; undefined where the answer is the user's. */
export const blockOf = (status: TelemetryStatus): TelemetryBlock | undefined =>
  (status.state === 'disabled' && status.reason !== 'user_opt_out' ? status.reason : undefined);

/** The privacy policy in the language of the interface. */
export const policyUrl = (): string => `https://github.com/${REPORT_REPOSITORY}/blob/main/${currentLanguage() === 'pt' ? 'PRIVACY.pt-BR.md' : 'PRIVACY.md'}`;
