import { expect, test } from 'vitest';
import { advancedStep, factsOf, nextStep, TOUR_COPY } from '@/components/tour/tour-steps';
import { INSTALL } from '@/components/tour/install-guide';
import { MESSAGES } from '@/i18n';
import type { SettingsInfo, State } from '../../src/types';
import { TOUR_STEPS } from '../../src/view-state';

const NONE = { workspaces: 0, sources: 0, startedTasks: 0, isActivityOpen: false };
const ALL = { workspaces: 1, sources: 1, startedTasks: 1, isActivityOpen: true };

test('each step leads to the next and the last to none (#657)', () => {
  expect(TOUR_STEPS.map(nextStep)).toEqual(['workspace', 'source', 'flow', 'start', 'activity', 'automation', undefined]);
});

test('workspace, source, start and activity move on once their action happened; tools, flow and automation wait for their button (#657)', () => {
  expect(advancedStep('workspace', NONE)).toBe('workspace');
  expect(advancedStep('workspace', { ...NONE, workspaces: 1 })).toBe('source');
  expect(advancedStep('workspace', { ...NONE, workspaces: 1, sources: 1 })).toBe('flow');
  expect(advancedStep('source', { ...NONE, sources: 1 })).toBe('flow');
  expect(advancedStep('start', { ...NONE, startedTasks: 1 })).toBe('activity');
  expect(advancedStep('activity', NONE)).toBe('activity');
  expect(advancedStep('activity', { ...NONE, isActivityOpen: true })).toBe('automation');
  expect(advancedStep('start', { ...NONE, startedTasks: 1, isActivityOpen: true })).toBe('automation');
  for (const step of ['tools', 'flow', 'automation'] as const) expect(advancedStep(step, ALL)).toBe(step);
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
