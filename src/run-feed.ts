import type { CommandRunStore, RunLabel } from './command-runs.js';
import { type ChannelInfo, commandChannel, type ConsoleStore, lineChannel } from './console.js';
import { feedConsole } from './console-feed.js';
import type { PtyHost } from './pty-host.js';
import { commandIn } from './run-commands.js';
import type { Command, Effect, HiveEvent, Terminal } from './types.js';

// What a terminal of an activity runs (#300, #972) and where that run is told: its console channel and the run facts. Out of server-spawn.ts,
// so a task's and a local activity's runs share it.

/** A command of the Comb or a typed line, ready to launch. */
export interface TerminalRun { label: RunLabel; command: string; env: Record<string, string>; timeout?: string; channel: ChannelInfo }

/** What the terminal runs in `workspace`: undefined for a plain one. A command is looked up by name only now, so one a save removed since the
 * click is refused instead of running something else (#511). A typed line has no env of its own and no timeout: its Stop ends it (#972). */
export function runOf(terminal: Pick<Terminal, 'command' | 'line'>, commands: readonly Command[], workspace: string): TerminalRun | { refusal: string } | undefined {
  const { command: name, line } = terminal;
  if (line !== undefined) return { label: { line }, command: line, env: {}, channel: lineChannel(workspace) };
  if (name === undefined) return undefined;
  const found = commandIn(commands, workspace, name);
  if (!found) return { refusal: `comando "${name}" não está habilitado no workspace ${workspace}` };
  const { command, env, timeout } = found;
  return { label: { name }, command, env, channel: commandChannel(workspace, name), ...(timeout === undefined ? {} : { timeout }) };
}

export interface RunFeedDeps {
  ptys: Pick<PtyHost, 'has' | 'subscribe'>;
  consoleStore: Pick<ConsoleStore, 'begin' | 'append' | 'end'>;
  commandRuns: Pick<CommandRunStore, 'begin' | 'end'>;
  dispatch(event: HiveEvent): Promise<Effect[]>;
}

/** Whose run it is; header: what its console run opens with, `#<id>` on a task or the workspace's name on a local activity. */
export interface RunPlacing { ptyId: string; activityId: string; workspace: string; header: string }

/** The launched run's output to its channel (#353) and its facts to the store (#971). Its timeout (#511) stops it the way its Stop does,
 * through the reducer's kill. */
export function feedRun({ ptys, consoleStore, commandRuns, dispatch }: RunFeedDeps, { ptyId, activityId, workspace, header }: RunPlacing, run: TerminalRun): void {
  const isFed = feedConsole({ ptys, consoleStore }, run.channel, ptyId, {
    label: header, onTimeout: () => void dispatch({ type: 'stop', ptyId }), ...(run.timeout === undefined ? {} : { timeout: run.timeout }),
    onEnd: (exitCode, isStopped) => commandRuns.end(ptyId, exitCode, isStopped),
  });
  // #971: the console's begin and end send the page its event first, and the fact follows in the same tick: a page that rereads on it finds it
  if (isFed) commandRuns.begin({ ...run.label, activityId, ptyId, channelId: run.channel.id }, workspace);
}
