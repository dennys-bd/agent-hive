// The app section's number fields, checked as the parser checks them: whole numbers between their bounds.
import { CONSOLE_LINES_MAX, CONSOLE_LINES_MIN, LINUX_STALL_LIMIT_MAX, LINUX_STALL_LIMIT_MIN } from '../../types.js';
import { type MessageKey, t } from '../i18n.js';
import type { SettingsDraft, SettingsProblem } from './settings-form.js';
import { isNonNegativeInt } from './settings-stages.js';

function rangeProblem(text: string, min: number, max: number, message: MessageKey): SettingsProblem | undefined {
  const value = Number(text.trim());
  return isNonNegativeInt(text) && value >= min && value <= max ? undefined : { section: 'app', message: t(message) };
}

/** The console's lines per channel (#353), then the Linux pressure limit (#976). */
export const appProblem = ({ consoleLines, linuxStallLimit }: SettingsDraft): SettingsProblem | undefined =>
  rangeProblem(consoleLines, CONSOLE_LINES_MIN, CONSOLE_LINES_MAX, 'settings.error.consoleLines')
  ?? rangeProblem(linuxStallLimit, LINUX_STALL_LIMIT_MIN, LINUX_STALL_LIMIT_MAX, 'settings.error.linuxStallLimit');
