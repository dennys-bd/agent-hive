import { expect, test } from 'vitest';
import { currentStep, factsOf, FINISHED, passed, reached, TOUR_COPY } from '@/components/tour/tour-steps';
import { INSTALL } from '@/components/tour/install-guide';
import { MESSAGES } from '@/i18n';
import type { SettingsInfo, State } from '../../src/types';
import { NEW_TOUR, TOUR_STEPS, type TourStep } from '../../src/view-state';

const NONE = { workspaces: 0, sources: 0, startedTasks: 0, isActivityOpen: false };
const ALL = { workspaces: 1, sources: 1, startedTasks: 1, isActivityOpen: true };

// The progress of a tour whose steps before `step` were seen
const at = (step: TourStep) => reached(NEW_TOUR, step);

test('the steps run tools, workspace, source, flow, start, activity, automation, each left by its button, and the last finishes the tour (#657)', () => {
  const walked: TourStep[] = [];
  let progress = NEW_TOUR;
  for (let step = currentStep(progress, NONE); step !== undefined; step = currentStep(progress, NONE)) {
    walked.push(step);
    progress = passed(progress, step);
  }
  expect(walked).toEqual(['tools', 'workspace', 'source', 'flow', 'start', 'activity', 'automation']);
  expect(progress).toEqual(FINISHED);
  expect(FINISHED).toEqual({ seen: TOUR_STEPS, done: true });
});

test('workspace, source, start and activity move on once their action happened; tools, flow and automation wait for their button (#657)', () => {
  expect(currentStep(at('workspace'), NONE)).toBe('workspace');
  expect(currentStep(at('workspace'), { ...NONE, workspaces: 1 })).toBe('source');
  expect(currentStep(at('workspace'), { ...NONE, workspaces: 1, sources: 1 })).toBe('flow');
  expect(currentStep(at('source'), { ...NONE, sources: 1 })).toBe('flow');
  expect(currentStep(at('start'), { ...NONE, startedTasks: 1 })).toBe('activity');
  expect(currentStep(at('activity'), NONE)).toBe('activity');
  expect(currentStep(at('start'), { ...NONE, startedTasks: 1, isActivityOpen: true })).toBe('automation');
  for (const step of ['tools', 'flow', 'automation'] as const) expect(currentStep(at(step), ALL)).toBe(step);
});

test('factsOf counts the workspaces and sources of the config and the task activities of the State, and passes whether an activity is open (#657)', () => {
  const info = { configured: true, home: '/home', language: 'en', agents: [], tools: [], config: { comb: { workspaces: [{ name: 'hive' }], sources: [] } } } as unknown as SettingsInfo;
  const state = { activities: [{ kind: 'task' }, { kind: 'local' }] } as unknown as State;
  expect(factsOf(info, state, true)).toEqual({ workspaces: 1, sources: 0, startedTasks: 1, isActivityOpen: true });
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
