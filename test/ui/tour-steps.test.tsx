import { expect, test } from 'vitest';
import { currentStep, factsOf, FINISHED, modeOf, passed, picksFlow, reached, replayStep, stepsFor, TOUR_COPY } from '@/components/tour/tour-steps';
import { INSTALL } from '@/components/tour/install-guide';
import { MESSAGES } from '@/i18n';
import type { DevToolsInfo, SettingsInfo, State } from '../../src/types';
import { FIRST_TOUR_STEPS, NEW_TOUR, TOUR_STEPS, type TourStep } from '../../src/view-state';

const NONE = { workspaces: 0, sources: 0, flows: 0, firstStage: '', startedTasks: 0, isActivityOpen: false };
const ALL = { ...NONE, workspaces: 1, sources: 1, startedTasks: 1, isActivityOpen: true };

const devTools = (status: 'notAllowed' | 'reopen' | 'allowed', losses = 0): DevToolsInfo => ({ supported: true, status, app: { id: 'a', name: 'A', isHive: false }, losses });
const OFF: DevToolsInfo = { supported: false };
const SEVEN = stepsFor(OFF, 'first');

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
  expect(stepsFor(devTools('notAllowed', 1), 'replay')).toEqual(TOUR_STEPS);
  expect(replayStep('devtools', TOUR_STEPS)).toBe('devtools');
  expect(replayStep('devtools', stepsFor(devTools('allowed'), 'replay'))).toBe('workspace');
});

test('factsOf counts the workspaces and sources of the config and the task activities of the State, and passes whether an activity is open (#657)', () => {
  const info = { configured: true, home: '/home', language: 'en', agents: [], tools: [], config: { comb: { workspaces: [{ name: 'hive' }], sources: [], flows: [{ name: 'delivery', stages: [{ name: 'Spec' }] }] } } } as unknown as SettingsInfo;
  const state = { activities: [{ kind: 'task' }, { kind: 'local' }] } as unknown as State;
  expect(factsOf(info, state, true)).toEqual({ workspaces: 1, sources: 0, flows: 1, firstStage: 'Spec', startedTasks: 1, isActivityOpen: true });
  expect(factsOf({ ...info, config: undefined }, undefined, false)).toEqual(NONE);
});

test('every step\'s copy exists in both languages, and every agent and tool has an https install page and a line per OS (#657)', () => {
  const keys = Object.values(TOUR_COPY).flatMap((c) => [c.title, ...c.text, ...(c.next ? [c.next] : []), ...(c.skip ? [c.skip] : [])]);
  for (const key of keys) expect([MESSAGES.en[key].trim() !== '', MESSAGES.pt[key].trim() !== ''], key).toEqual([true, true]);
  expect(Object.keys(INSTALL).sort()).toEqual(['claude', 'codex', 'copilot', 'gh', 'git', 'glab']);
  for (const [name, guide] of Object.entries(INSTALL)) {
    expect(guide.url, name).toMatch(/^https:\/\//);
    expect(Object.keys(guide.commands).sort(), name).toEqual(['linux', 'mac', 'windows']);
  }
});

test('the Developer Tools step comes second while the permission is missing or waits for a reopen; without it the tour has seven steps (#937)', () => {
  for (const status of ['notAllowed', 'reopen'] as const) expect(stepsFor(devTools(status), 'first')).toEqual(TOUR_STEPS);
  for (const info of [OFF, devTools('allowed'), { supported: true, status: 'unknown' } as const]) expect(stepsFor(info, 'first')).toEqual(FIRST_TOUR_STEPS);
  expect(stepsFor(devTools('notAllowed', 1), 'first')).toEqual(TOUR_STEPS);
});

test('a tour done before the step existed shows it alone, whatever already happened; one that lost the permission does not (#937)', () => {
  const before = { seen: FIRST_TOUR_STEPS, done: true };
  expect(modeOf(before)).toBe('new');
  expect(currentStep(before, stepsFor(devTools('notAllowed'), 'new'), ALL)).toBe('devtools');
  expect(currentStep(before, stepsFor(devTools('notAllowed', 1), 'new'), NONE)).toBeUndefined();
  const after = passed(before, 'devtools');
  expect(after).toEqual(FINISHED);
  expect(currentStep(after, stepsFor(devTools('notAllowed'), 'new'), NONE)).toBeUndefined();
});

test('the flow step picks in a first tour over one flow no task started in, and at no other time (#368)', () => {
  const fresh = { ...NONE, flows: 1 };
  expect(picksFlow(fresh, 'first')).toBe(true);
  expect([picksFlow(fresh, 'replay'), picksFlow({ ...fresh, flows: 2 }, 'first'), picksFlow({ ...fresh, startedTasks: 1 }, 'first')]).toEqual([false, false, false]);
});
