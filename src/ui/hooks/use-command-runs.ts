import { useEffect, useState } from 'react';
import type { CommandRun, CommandRunState } from '../../command-runs';
import { type ConsoleChannels, shownChannel, useConsoleChannelsContext } from '@/hooks/use-console';
import { getJson } from '@/lib/api';

/** seen: the pty ids of the failures whose console was opened, in this page's memory alone. */
export interface CommandRuns { runs: readonly CommandRun[]; seen: ReadonlySet<string> }

const STATES: readonly CommandRunState[] = ['running', 'done', 'failed'];
const TEXTS = ['activityId', 'ptyId', 'channelId', 'startedAt'] as const;

// One entry of GET /command-runs' answer: a command by its name or a typed line, never both
function isRun(value: unknown): value is CommandRun {
  if (typeof value !== 'object' || value === null) return false;
  const run = value as Record<string, unknown>;
  return TEXTS.every((key) => typeof run[key] === 'string') && STATES.includes(run.state as CommandRunState) && (typeof run.name === 'string') !== (typeof run.line === 'string');
}

const openChannel = (channels: ConsoleChannels | undefined): string | undefined =>
  (channels?.isOpen && channels.tab === 'console' ? shownChannel(channels.channels, channels.selection)?.id : undefined);

// The same set when nothing changed, so the render that asks settles
function nextSeen(seen: ReadonlySet<string>, runs: readonly CommandRun[], channel: string | undefined): ReadonlySet<string> {
  const next = new Set(runs.filter((run) => seen.has(run.ptyId) || (run.state === 'failed' && run.channelId === channel)).map((run) => run.ptyId));
  return next.size === seen.size && [...next].every((id) => seen.has(id)) ? seen : next;
}

/** Every activity's command runs (#971), for the monitor's panels (#973): read on mount and whenever the console's channels are read again, which
 * a run's start and end both cause. A failed read keeps the last list. Outside a Dashboard nothing says when to read, so nothing is. */
export function useCommandRuns(): CommandRuns {
  const channels = useConsoleChannelsContext();
  const stamp = channels?.stamp;
  const [runs, setRuns] = useState<readonly CommandRun[]>([]);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (stamp === undefined) return undefined;
    let isCurrent = true; // an older read answering late never replaces a newer one
    getJson<unknown>('/command-runs').then(
      (value) => { if (isCurrent) setRuns(Array.isArray(value) ? value.filter(isRun) : []); },
      () => undefined,
    );
    return () => { isCurrent = false; };
  }, [stamp]);
  // Set while rendering: an effect would let a failure already on show in the console flash its chip
  const now = nextSeen(seen, runs, openChannel(channels));
  if (now !== seen) setSeen(now);
  return { runs, seen: now };
}
