import { commandsIn, isControlExceptTab } from './run-commands.js';
import type { Refusal } from './server-tasks.js';
import type { Command, Language } from './types.js';
import { tIn } from './ui/i18n.js';

const HTTP_BAD_REQUEST = 400;
const UNKNOWN_COMMAND_MESSAGE = 'comando desconhecido';

/** What POST /activities/:id/run starts: a command of the workspace's menu (#300) or a line the user typed (#972). */
export type RunRequest = { command: string } | { line: string };

const refusal = (message: string): Refusal => ({ status: HTTP_BAD_REQUEST, message });

/** The run the body asks for in `workspace`, or why not. A line follows Settings' rule for a command's: one shell line, with no control
 * character but a tab, looked for before the trim, which would drop a line break at either end without a word. */
export function runRequest(body: unknown, commands: readonly Command[], workspace: string, language: Language): RunRequest | Refusal {
  const { command, line } = (body ?? {}) as { command?: unknown; line?: unknown };
  if (line === undefined) {
    // #755: the route serves the menu, so a stages-only command is as unknown here as a name the Comb lacks
    const found = commandsIn(commands, workspace).find((c) => c.name === command);
    return found === undefined ? refusal(UNKNOWN_COMMAND_MESSAGE) : { command: found.name };
  }
  if (command !== undefined || typeof line !== 'string') return refusal(tIn(language, 'refusal.runBody'));
  if ([...line].some(isControlExceptTab)) return refusal(tIn(language, 'refusal.lineControl'));
  const trimmed = line.trim();
  return trimmed === '' ? refusal(tIn(language, 'refusal.runBody')) : { line: trimmed };
}
