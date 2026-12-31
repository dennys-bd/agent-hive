import { expect, test } from 'vitest';
import type { CommandRun } from '../../src/command-runs';
import { askOf, commandChips, runName, stopwatch } from '@/lib/monitor-commands';
import { commandRun } from './monitor-panel-harness';

// What a panel's command chips say (#973)
const START = Date.parse('2026-12-31T10:00:00.000Z');
const at = (seconds: number): string => new Date(START + seconds * 1000).toISOString();
const ended = (ptyId: string, from: number, to: number, over: Partial<CommandRun> = {}): CommandRun =>
  commandRun({ ptyId, state: 'done', startedAt: at(from), endedAt: at(to), exitCode: 0, ...over });
const failed = (ptyId: string, from: number, to: number): CommandRun => ended(ptyId, from, to, { state: 'failed', exitCode: 1 });
const none: ReadonlySet<string> = new Set();
/** The pty ids of what runs, then the result's. */
const shown = (runs: readonly CommandRun[], seconds: number, seen = none) => {
  const { running, result } = commandChips(runs, 'a-I1', seen, START + seconds * 1000);
  return [running.map((run) => run.ptyId), result?.ptyId];
};

test('what runs comes oldest start first, and another activity\'s runs are left out (#973)', () => {
  expect(shown([commandRun()], 5)).toEqual([['R1'], undefined]);
  const late = commandRun({ ptyId: 'R2', startedAt: at(3) });
  expect(shown([late, commandRun(), commandRun({ ptyId: 'R3', activityId: 'a-I2' })], 5)).toEqual([['R1', 'R2'], undefined]);
});

test('a done run shows until 10 seconds after its end (#973)', () => {
  const runs = [ended('R1', 0, 5)];
  expect(shown(runs, 14.9)).toEqual([[], 'R1']);
  expect(shown(runs, 15)).toEqual([[], undefined]);
});

test('a failure stands until it is seen or a command starts, at its very end included (#973)', () => {
  const failure = failed('R1', 0, 5);
  expect(shown([failure], 5000)).toEqual([[], 'R1']);
  expect(shown([failure], 6, new Set(['R1']))).toEqual([[], undefined]);
  expect(shown([failure, commandRun({ ptyId: 'R2', startedAt: at(5) })], 6)).toEqual([['R2'], undefined]);
  expect(shown([failure, ended('R2', 6, 7, { stopped: true })], 8)).toEqual([[], undefined]);
});

test('a run that failed as it started still shows (#973)', () => {
  expect(shown([failed('R1', 5, 5)], 6)).toEqual([[], 'R1']);
});

test('a stopped run never shows (#973)', () => {
  expect(shown([ended('R1', 0, 5, { stopped: true })], 6)).toEqual([[], undefined]);
});

test('a failure shows beside a run that had started before its end (#973)', () => {
  expect(shown([commandRun({ ptyId: 'R2', startedAt: at(1) }), failed('R1', 0, 5)], 60)).toEqual([['R2'], 'R1']);
});

test('a newer done covers an older failure, which returns after it (#973)', () => {
  const runs = [failed('R1', 0, 5), ended('R2', 1, 8)];
  expect(shown(runs, 9)).toEqual([[], 'R2']);
  expect(shown(runs, 18)).toEqual([[], 'R1']);
});

test('the stopwatch: minutes and seconds, hours past the first, and never below zero (#973)', () => {
  expect([8_999, 65_000, 3_723_000, -4_000].map(stopwatch)).toEqual(['0:08', '1:05', '1:02:03', '0:00']);
});

test('a run goes by its command\'s name or its line (#973)', () => {
  expect([runName({ name: 'seed' }), runName({ line: 'pnpm lint' })]).toEqual(['seed', 'pnpm lint']);
});

test('a text equal to a command\'s name asks for that command, any other for a line, a blank for nothing (#973)', () => {
  const commands = ['hive test', 'seed'];
  expect(['seed', '  hive test ', 'hive te', ' pnpm lint ', '   '].map((text) => askOf(text, commands)))
    .toEqual([{ command: 'seed' }, { command: 'hive test' }, { line: 'hive te' }, { line: 'pnpm lint' }, undefined]);
});
