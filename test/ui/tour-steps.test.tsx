import { expect, test } from 'vitest';
import { currentStep, factsOf, FINISHED, modeOf, passed, picksFlow, reached, replayStep, stepsFor, TOUR_COPY } from '@/components/tour/tour-steps';
import { INSTALL } from '@/components/tour/install-guide';
import { MESSAGES } from '@/i18n';
import type { DevToolsInfo, SettingsInfo, State, TelemetryStatus } from '../../src/types';
import { FIRST_TOUR_STEPS, NEW_TOUR, TOUR_STEPS, type TourStep } from '../../src/view-state';

const NONE = { workspaces: 0, sources: 0, flows: 0, firstStage: '', startedTasks: 0, isActivityOpen: false };
const ALL = { ...NONE, workspaces: 1, sources: 1, startedTasks: 1, isActivityOpen: true };

const devTools = (status: 'notAllowed' | 'reopen' | 'allowed', losses = 0): DevToolsInfo => ({ supported: true, status, app: { id: 'a', name: 'A', isHive: false }, losses });
const OFF: DevToolsInfo = { supported: false };
const BLOCKED: TelemetryStatus = { state: 'disabled', reason: 'no_key' };
const ASKED: TelemetryStatus = { state: 'pending' };
const SEVEN = stepsFor(OFF, BLOCKED, 'first');

// The progress of a tour whose steps before `step` were seen
const at = (step: TourStep) => reached(NEW_TOUR, step);

test('the steps run tools, workspace, source, flow, start, activity, automation, each left by its button, and the last finishes the tour (#657)', () => {
  const walked: TourStep[] = [];
  let progress = NEW_TOUR;
  for (let step = currentStep(progress, SEVEN, NONE); step !== undefined; step = currentStep(progress, SEVEN, NONE)) {
    walked.push(step);
    progress = passed(progress, step);
  }
  expect(walked).toEqual(['tools', 'workspace', 'source', 'flow', 'start', 'activity', 'automation']);
  expect(progress).toEqual(FINISHED);
  expect(FINISHED).toEqual({ seen: TOUR_STEPS, done: true });
});

test('workspace, source, start and activity move on once their action happened; tools, flow and automation wait for their button (#657)', () => {
  expect(currentStep(at('workspace'), SEVEN, NONE)).toBe('workspace');
  expect(currentStep(at('workspace'), SEVEN, { ...NONE, workspaces: 1 })).toBe('source');
  expect(currentStep(at('workspace'), SEVEN, { ...NONE, workspaces: 1, sources: 1 })).toBe('flow');
  expect(currentStep(at('source'), SEVEN, { ...NONE, sources: 1 })).toBe('flow');
  expect(currentStep(at('start'), SEVEN, { ...NONE, startedTasks: 1 })).toBe('activity');
  expect(currentStep(at('activity'), SEVEN, NONE)).toBe('activity');
  expect(currentStep(at('start'), SEVEN, { ...NONE, startedTasks: 1, isActivityOpen: true })).toBe('automation');
  for (const step of ['tools', 'flow', 'automation'] as const) expect(currentStep(at(step), SEVEN, ALL)).toBe(step);
});

test('a replay shows the Developer Tools step even after a loss, and passes it once the permission is there (#937)', () => {
  expect(stepsFor(devTools('notAllowed', 1), ASKED, 'replay')).toEqual(TOUR_STEPS);
  expect(replayStep('devtools', TOUR_STEPS)).toBe('devtools');
  expect(replayStep('devtools', stepsFor(devTools('allowed'), BLOCKED, 'replay'))).toBe('workspace');
});

test('factsOf counts the workspaces and sources of the config and the task activities of the State, and passes whether an activity is open (#657)', () => {
  const info = { configured: true, home: '/home', language: 'en', agents: [], tools: [], config: { comb: { workspaces: [{ name: 'hive' }], sources: [], flows: [{ name: 'delivery', stages: [{ name: 'Spec' }] }] } } } as unknown as SettingsInfo;
  const state = { activities: [{ kind: 'task' }, { kind: 'local' }] } as unknown as State;
  expect(factsOf(info, state, true)).toEqual({ workspaces: 1, sources: 0, flows: 1, firstStage: 'Spec', startedTasks: 1, isActivityOpen: true });
  expect(factsOf({ ...info, config: undefined }, undefined, false)).toEqual(NONE);
});

test('every step\'s copy exists in both languages, and every agent and tool has an https install page; the guide holds no winget or apt line (#657, #1343)', () => {
  const keys = Object.values(TOUR_COPY).flatMap((c) => [c.title, ...c.text, ...(c.next ? [c.next] : []), ...(c.skip ? [c.skip] : [])]);
  for (const key of keys) expect([MESSAGES.en[key].trim() !== '', MESSAGES.pt[key].trim() !== ''], key).toEqual([true, true]);
  expect(Object.keys(INSTALL).sort()).toEqual(['claude', 'codex', 'copilot', 'gh', 'git', 'glab']);
  for (const [name, guide] of Object.entries(INSTALL)) {
    expect(guide.url, name).toMatch(/^https:\/\//);
    expect(guide.commands.mac, name).toBeDefined();
    expect(Object.values(guide.commands).join('\n'), name).not.toMatch(/winget|\bapt\b/);
  }
});

test('off macOS, where Developer Tools is not supported, the tour has eight steps at most (#1343)', () => {
  for (const mode of ['first', 'new', 'replay'] as const) expect(stepsFor(OFF, ASKED, mode).length, mode).toBeLessThanOrEqual(8);
});

test('the Developer Tools step comes second while the permission is missing or waits for a reopen; without it the tour has seven steps (#937)', () => {
  for (const status of ['notAllowed', 'reopen'] as const) expect(stepsFor(devTools(status), ASKED, 'first')).toEqual(TOUR_STEPS);
  for (const info of [OFF, devTools('allowed'), { supported: true, status: 'unknown' } as const]) expect(stepsFor(info, BLOCKED, 'first')).toEqual(FIRST_TOUR_STEPS);
  expect(stepsFor(devTools('notAllowed', 1), ASKED, 'first')).toEqual(TOUR_STEPS);
});

test('a tour done before the step existed shows it alone, whatever already happened; one that lost the permission does not (#937)', () => {
  const before = { seen: FIRST_TOUR_STEPS, done: true };
  expect(modeOf(before)).toBe('new');
  expect(currentStep(before, stepsFor(devTools('notAllowed'), BLOCKED, 'new'), ALL)).toBe('devtools');
  expect(currentStep(before, stepsFor(devTools('notAllowed', 1), BLOCKED, 'new'), NONE)).toBeUndefined();
  const after = passed(before, 'devtools');
  expect(after).toEqual({ seen: TOUR_STEPS.filter((step) => step !== 'telemetry'), done: true }); // never shown there, so never seen (#761)
  expect(currentStep(after, stepsFor(devTools('notAllowed'), BLOCKED, 'new'), NONE)).toBeUndefined();
});

test('the flow step picks in a first tour over one flow no task started in, and at no other time (#368)', () => {
  const fresh = { ...NONE, flows: 1 };
  expect(picksFlow(fresh, 'first')).toBe(true);
  expect([picksFlow(fresh, 'replay'), picksFlow({ ...fresh, flows: 2 }, 'first'), picksFlow({ ...fresh, startedTasks: 1 }, 'first')]).toEqual([false, false, false]);
});

test('the telemetry question comes before automation in a first tour and a replay, where the Hive can send, and passes once answered (#761)', () => {
  const asked = stepsFor(OFF, ASKED, 'first');
  expect(asked).toEqual(['tools', 'workspace', 'source', 'flow', 'start', 'activity', 'telemetry', 'automation']);
  expect(currentStep(at('telemetry'), asked, ALL)).toBe('telemetry');
  expect(currentStep(at('telemetry'), asked, { ...ALL, isTelemetryAnswered: true })).toBe('automation');
  expect(stepsFor(OFF, { state: 'disabled', reason: 'user_opt_out' }, 'replay')).toContain('telemetry');
  for (const reason of ['do_not_track', 'product_disabled', 'ci', 'no_key', 'benchmark_run', 'store_unavailable'] as const) {
    expect(stepsFor(OFF, { state: 'disabled', reason }, 'first'), reason).not.toContain('telemetry');
  }
});

test('a home that had finished the tour is never asked, whether it saw the steps one by one or before they were kept (#761)', () => {
  for (const seen of [FIRST_TOUR_STEPS, TOUR_STEPS.filter((step) => step !== 'telemetry')]) {
    const before = { seen, done: true };
    expect(currentStep(before, stepsFor(OFF, ASKED, modeOf(before)), NONE)).toBeUndefined();
  }
});
