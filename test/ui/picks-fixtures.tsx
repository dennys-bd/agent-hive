import type { ReactElement, ReactNode } from 'react';
import { PicksContext } from '@/lib/picks';
import type { EffectiveLimits, NextPicks, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { flowed } from '../fixtures/main-flow.js';
import { movedWork, type WithWork } from '../fixtures/work';

// What the next picks' UI tests share (#1394): a state of idle tasks in build, and the picks as Dashboard provides them.
export const LIMITS: EffectiveLimits = { signal: 'green', floor: { signal: 'green' }, signalRules: [], capRules: [], disabledRules: [], stageCaps: {}, stageCapRules: {} };
export const idle = (n: number, extra: Partial<WithWork> = {}): WithWork => ({ item: { itemId: `I${n}`, id: String(n), title: `Task ${n}`, body: '', url: '' }, stage: 'build', boardColumn: 'Ready', auto: true, ...extra });
export const stateOf = (tasks: WithWork[], extra: Partial<State> = {}): State => movedWork<State>({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 5, workers: [], terminals: [], ...flowed([{ name: 'build', from: { board: ['Ready'] }, prompt: 'x' }, { name: 'ship', from: {}, prompt: 'y' }], []), tasks, sourceOrder: [], localCount: 0,
  benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive', 'site'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {},
  deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, ...extra,
});
export const withPicks = (ui: ReactNode, picks: Partial<NextPicks>, limits: EffectiveLimits = LIMITS): ReactElement =>
  <PicksContext.Provider value={{ picks: { places: {}, holds: {}, ...picks }, limits }}>{ui}</PicksContext.Provider>;
