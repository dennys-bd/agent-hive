import { beforeEach, expect, test } from 'vitest';
import type { Worker } from '../../src/types';
import { setLanguage } from '@/i18n';
import { type PanelChip, panelChips, panelStatus, panelTime, shownChip, sleepingFor } from '@/lib/monitor-panel';
import { asleepTask, liveTask, localOf, runOf, S1, S2, sessionOf, taskOf, terminalOf } from './monitor-panel-harness';

// What a monitor's panel says of its activity (#964): its chips, the one it shows, its status and its time
const NOW = new Date(2026, 6, 6, 12, 0).getTime();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const brief = (chips: PanelChip[]): unknown[] => chips.map(({ key, ptyId, isAsleep }) => [key, ptyId, isAsleep]);

beforeEach(() => setLanguage('pt'));

test('a task lists its sessions, awake or asleep, then its terminals; a change of status moves nothing (#964)', () => {
  const run = runOf('W2');
  const of = (status: 'working' | 'waiting') => taskOf('I1', {
    runs: [run, runOf('T1', { kind: 'terminal' })], slept: [{ run: runOf('W1'), sessionId: S1 }], terminals: [terminalOf('T1', { n: 1 }), terminalOf('T2', { n: 2, asleep: true })],
    sessions: [{ session: sessionOf(S1), status: 'empty' }, { session: sessionOf(S2), run, status }],
  });
  expect(brief(panelChips(of('working')))).toEqual([[S1, 'W1', true], [S2, 'W2', false], ['T1', 'T1', false], ['T2', 'T2', true]]);
  expect(panelChips(of('waiting'))).toEqual(panelChips(of('working')));
  const [, live, terminal] = panelChips(of('working'));
  expect([live.who?.id, live.label, live.shown]).toEqual([S2, undefined, { ptyId: 'W2', sessionId: S2 }]);
  expect([terminal.who, terminal.label, terminal.shown]).toEqual([undefined, 'terminal 1', { ptyId: 'T1' }]);
});

test('a captured session has one chip, on its terminal\'s pty (#964)', () => {
  const run = runOf('W1', { terminalId: 'T1' });
  const activity = taskOf('I1', { runs: [run], sessions: [{ session: sessionOf(S1), run, status: 'working' }], terminals: [terminalOf('T1', { runId: 'W1' })] });
  expect(brief(panelChips(activity))).toEqual([[S1, 'T1', false]]);
});

test('a kept session with no run has no pty; a sleeping run with no session id, and a live run not kept yet, have a chip of their own (#964)', () => {
  const [gone] = panelChips(asleepTask('I1', S1));
  expect([gone.key, gone.shown, gone.ptyId, gone.run, gone.isAsleep]).toEqual([S1, { sessionId: S1 }, undefined, undefined, true]);
  const young = taskOf('I1', { runs: [runOf('W2')], sessions: [{ run: runOf('W2'), status: 'working' }], slept: [{ run: runOf('W1') }, { run: runOf('T1', { kind: 'terminal' }) }] });
  expect(brief(panelChips(young))).toEqual([['W2', 'W2', false], ['W1', 'W1', true]]); // the sleeping terminal comes from `terminals`
});

test('a run held for approval reads sleeping but is live, so its terminal takes keys (#964)', () => {
  const run = runOf('W1');
  expect(brief(panelChips(taskOf('I1', { runs: [run], sessions: [{ session: sessionOf(S1), run, status: 'empty' }] })))).toEqual([[S1, 'W1', false]]);
});

test('a local activity lists its kept sessions, then the live ones not kept yet (#964)', () => {
  const kept = runOf('W1');
  const young = runOf('W2');
  const activity = localOf({
    runs: [kept, young], sessions: [{ run: kept, status: 'working' }, { run: young, status: 'working' }],
    kept: [{ session: sessionOf(S1), run: kept, status: 'working' }, { session: sessionOf(S2), status: 'empty' }],
  });
  expect(brief(panelChips(activity))).toEqual([[S1, 'W1', false], [S2, undefined, true], ['W2', 'W2', false]]);
});

test('a stored choice is found by its session after a continue changed the pty, by its pty for a terminal; one that is gone gives the default (#964)', () => {
  const run = runOf('W9');
  const activity = taskOf('I1', {
    runs: [run], sessions: [{ session: sessionOf(S1), run, status: 'working' }, { session: sessionOf(S2), status: 'empty' }], terminals: [terminalOf('T1')],
  });
  const chips = panelChips(activity);
  const key = (stored?: Parameters<typeof shownChip>[2]): string | undefined => shownChip(activity, chips, stored)?.key;
  expect(key({ ptyId: 'W1', sessionId: S1 })).toBe(S1);
  expect(key({ sessionId: S2 })).toBe(S2); // asleep, and still the user's pick
  expect(key({ ptyId: 'T1' })).toBe('T1');
  expect(key({ ptyId: 'W7', sessionId: 'gone' })).toBe(S1);
  expect(key()).toBe(S1);
});

test('with no choice it shows the first live run, else the sleeping session used last, else the first chip; none with no chip (#964)', () => {
  const stage = runOf('W2', { kind: 'stage' });
  const live = taskOf('I1', { runs: [stage, runOf('W1')], sessions: [{ session: sessionOf(S1), run: runOf('W1'), status: 'waiting' }, { session: sessionOf(S2), run: stage, status: 'working' }] });
  const asleep = taskOf('I1', { sessions: [{ session: sessionOf(S1, ago(5)), status: 'empty' }, { session: sessionOf(S2, ago(90)), status: 'empty' }] });
  const terminals = taskOf('I1', { terminals: [terminalOf('T1', { asleep: true })] });
  const keyOf = (activity: ReturnType<typeof taskOf>): string | undefined => shownChip(activity, panelChips(activity))?.key;
  expect([keyOf(live), keyOf(asleep), keyOf(terminals), keyOf(taskOf('I1'))]).toEqual([S2, S1, 'T1', undefined]);
});

test('the status is the task\'s; a local activity\'s is its most urgent session\'s, empty with none (#964)', () => {
  expect(panelStatus(taskOf('I1', { status: 'external' }))).toBe('external');
  expect(panelStatus(localOf({ sessions: [{ run: runOf('W1'), status: 'working' }, { run: runOf('W2'), status: 'waiting' }] }))).toBe('waiting');
  expect(panelStatus(localOf())).toBe('empty');
});

test('the time: since the oldest wait, since the last use asleep, else the time worked; none for a local activity (#964)', () => {
  const activity = liveTask('I1', 'W1', S1);
  const worker = (id: string, extra: Partial<Worker>): Worker => ({ id, status: 'waiting', activityId: activity.activity.id, ...extra });
  const workers = [worker('w1', { waitingSince: ago(3) }), worker('w2', { waitingSince: ago(12) }), worker('w3', { waitingSince: ago(50), activityId: 'other' })];
  expect(panelTime({ ...activity, status: 'waiting' }, workers, NOW)).toBe('há 12 min');
  const asleep = taskOf('I1', { status: 'empty', sleeping: true, sessions: [{ session: sessionOf(S1, ago(24 * 60)), status: 'empty' }, { session: sessionOf(S2, ''), status: 'empty' }] });
  expect(panelTime(asleep, [], NOW)).toBe('ontem');
  expect(panelTime(taskOf('I1', { status: 'empty', sleeping: true, terminals: [terminalOf('T1', { asleep: true })] }), [], NOW)).toBeUndefined();
  const record = { ...activity.record, usage: { tokens: 0, ms: 3 * 3_600_000, waitingMs: 3_600_000, parts: [] } };
  expect(panelTime({ ...activity, record, records: [record] }, [], NOW)).toBe('2h');
  expect(panelTime(localOf({ sleeping: true }), [], NOW)).toBeUndefined();
});

test('a sleeping chip says how long ago its session was used; under a minute, or with no session, only that it sleeps (#966)', () => {
  const said = (lastUsedAt: string): string => {
    const [chip] = panelChips(taskOf('I1', { sessions: [{ session: sessionOf(S1, lastUsedAt), status: 'empty' }], slept: [{ run: runOf('W1'), sessionId: S1 }] }));
    return sleepingFor(chip, NOW);
  };
  const [terminal] = panelChips(taskOf('I1', { terminals: [terminalOf('T1', { asleep: true })] }));
  const all = (): string[] => [ago(0.5), ago(20), ago(120), ago(24 * 60), ago(3 * 24 * 60), ''].map(said);
  expect(all()).toEqual(['dormindo', 'dormindo há 20 min', 'dormindo há 2 h', 'dormindo desde ontem', 'dormindo há 3 dias', 'dormindo']);
  expect(sleepingFor(terminal, NOW)).toBe('dormindo');
  setLanguage('en');
  expect(all().slice(1, 5)).toEqual(['sleeping · last used 20 min ago', 'sleeping · last used 2 h ago', 'sleeping · last used yesterday', 'sleeping · last used 3 days ago']);
  expect(sleepingFor(terminal, NOW)).toBe('sleeping');
});

test('a kept session with no run keeps its time too (#966)', () => {
  const [gone] = panelChips(asleepTask('I1', S1));
  expect(gone.lastUsedAt).toBe('2026-07-05T09:00:00.000Z');
});
