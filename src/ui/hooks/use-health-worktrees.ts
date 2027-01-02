// GET /health/worktrees as the page reads it (#984). The daemon measures at most every 10 minutes: this only hears of a measure that ended.
import type { WorktreesSize } from '../../health/types.js';
import { createPoll, isObject } from '@/hooks/create-poll';

export const WORKTREES_POLL_MS = 60_000;

const isSize = (value: unknown): value is WorktreesSize => isObject(value) && Array.isArray(value.unread) && Array.isArray(value.notRunning);

export const useWorktreesSize = createPoll('/health/worktrees', WORKTREES_POLL_MS, isSize);
