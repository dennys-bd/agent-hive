// The words of the automation's next picks (#1394): how a task with a place starts, and what holds one without. No final period: a line adds
// it, a list does not. A blocked task's line is StartHold.tsx's, since it holds links.
import { liveDefaultAgent } from '../../agents.js';
import { behaviourOf, mayResume } from '../../signals.js';
import { durationMs, stageOf } from '../../tasks.js';
import type { EffectiveLimits, StartHold, State, Task, UsageRule } from '../../types.js';
import { workerCount } from '../../worker-count.js';
import { t, tPlural } from '../i18n.js';
import { compact, describeRules, duration, fmt, HOUR_MS } from './usage.js';

export interface HoldScope { task: Task; state: State; limits: EffectiveLimits; now: number }

const MINUTE_MS = 60_000;
const span = (ms: number): string => (ms < HOUR_MS ? duration(ms) : compact(ms));
const joined = (...parts: (string | undefined)[]): string => parts.filter((part) => part !== undefined).join('. ');

// What a rule lowered a limit from, and the rule; nothing while the limit in force is the usual one. `normal` absent = no limit
function lowered(state: State, normal: number | undefined, inForce: number, rules: UsageRule[] = []): string | undefined {
  if (rules.length === 0 || (normal !== undefined && normal <= inForce)) return undefined;
  return t('hold.lowered', { normal: normal ?? t('hold.noLimit'), rules: describeRules(rules, liveDefaultAgent(state)) });
}

function delayText({ dueAt }: Extract<StartHold, { kind: 'delay' }>, { task, state, now }: HoldScope): string {
  const after = durationMs(stageOf(state.stages, task.stage)?.after ?? '') ?? 0;
  // Rounded up, never 0: the hold lasts until the server says it ended
  const left = dueAt === undefined ? undefined : Math.max(1, Math.ceil((Date.parse(dueAt) - now) / MINUTE_MS)) * MINUTE_MS;
  return joined(t('hold.delay', { after: span(after) }), left === undefined ? undefined : t('hold.delay.left', { left: span(left) }));
}

function stageLimitText({ used, ahead, limit }: Extract<StartHold, { kind: 'stageLimit' }>, { task, state, limits }: HoldScope): string {
  const stage = task.stage ?? '';
  const rules = Object.hasOwn(limits.stageCapRules, stage) ? limits.stageCapRules[stage] : undefined;
  return joined(
    t('hold.stageLimit', { stage, used, limit }),
    ahead === 0 ? undefined : tPlural('hold.ahead', ahead, { n: ahead }),
    lowered(state, stageOf(state.stages, stage)?.maxWorkers, limit, rules),
  );
}

// No rule lowers a workspace's limit (#1401), so it never says what the usual one is
const workspaceLimitText = ({ workspace, used, ahead, limit }: Extract<StartHold, { kind: 'workspaceLimit' }>): string =>
  joined(t('hold.workspaceLimit', { workspace, used, limit }), ahead === 0 ? undefined : tPlural('hold.ahead', ahead, { n: ahead }));

// The row of the signal in force (#727): one that starts and resumes nothing says so once, whatever the task is
function signalText({ effect }: Extract<StartHold, { kind: 'signal' }>, { state, limits: { signal } }: HoldScope): string {
  const row = behaviourOf(signal, state.signals);
  return t(row.newTasks === 'never' && !mayResume(row) ? 'hold.signal.nothing' : `hold.signal.${effect}`, { signal });
}

/** What holds the task, in one sentence or two. */
export function holdText(hold: Exclude<StartHold, { kind: 'blocked' }>, scope: HoldScope): string {
  const { state, limits } = scope;
  switch (hold.kind) {
    case 'autoOff': return t('hold.autoOff');
    case 'noWorkspace': return t('hold.noWorkspace');
    case 'delay': return delayText(hold, scope);
    case 'stageLimit': return stageLimitText(hold, scope);
    case 'workspaceLimit': return workspaceLimitText(hold);
    case 'signal': return signalText(hold, scope);
    case 'budget': return t(`hold.budget.${hold.window}`, { used: fmt(hold.used), limit: fmt(hold.limit) });
    case 'workerLimit': return joined(t('hold.workerLimit'), lowered(state, state.maxConcurrent, 0, limits.capRules));
  }
}

/** When a task with a place starts: how many go before it, and how many workers are busy of the limit in force. */
export function placeText(place: number, state: State, limits: EffectiveLimits): string {
  const limit = limits.maxWorkers ?? state.maxConcurrent;
  const n = place - 1;
  const vars = { n, used: workerCount(state.workers), limit };
  return joined(n === 0 ? t('pick.starts', vars) : tPlural('pick.startsAfter', n, vars), lowered(state, state.maxConcurrent, limit, limits.capRules));
}
