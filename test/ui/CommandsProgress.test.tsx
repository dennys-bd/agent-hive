import { beforeEach, expect, test } from 'vitest';
import { barError, evaluateProgress, taskError } from '@/components/CommandsProgress';
import { setLanguage } from '@/i18n';
import type { Stage, State, Task } from '../../src/types';
import { SOURCE_ACTION_FAILED, STAGE_GONE } from '../../src/types';
import { withWork } from '../fixtures/work';

beforeEach(() => setLanguage('en'));

test('a task halted because its stage was deleted reads in the viewer\'s language (#861)', () => {
  expect(taskError(`${STAGE_GONE}Backlog`)).toBe('The stage "Backlog" no longer exists');
  setLanguage('pt');
  expect(taskError(`${STAGE_GONE}Backlog`)).toBe('A etapa "Backlog" não existe mais');
});

test('an evaluation reads avaliando · n revisores, then julgando; its failures read in the viewer\'s language (#877)', () => {
  setLanguage('pt');
  const stage: Stage = { name: 'eval', from: { board: ['Eval'] }, action: 'evaluate', reviewers: [{ agent: 'claude', focus: 'a' }, { agent: 'codex', focus: 'b' }], judge: { agent: 'claude' }, threshold: 7, rubric: 'Tests cover it?' };
  const task: Task = { item: { itemId: 'I1', id: '1', title: 'T', body: '', url: '' }, stage: 'eval', boardColumn: '', auto: true };
  const run = { stage: 'eval', runId: 'r', workerId: 'w', startedAt: '2026-10-21T10:00:00.000Z', phase: 'reviewing' as const };
  const at = (work: Record<string, unknown>): State => withWork({ stages: [stage], tasks: [task], activities: [], activityRecords: [], workers: [], terminals: [] } as unknown as State, 'I1', work);
  expect(evaluateProgress(task, at({ evaluate: run }))).toBe('avaliando · 2 revisores');
  expect(evaluateProgress(task, at({ evaluate: { ...run, phase: 'judging' } }))).toBe('julgando');
  expect(evaluateProgress(task, at({ evaluate: run, setup: { step: 'x' } }))).toBeUndefined();
  expect(evaluateProgress(task, at({}))).toBeUndefined();
  expect(taskError('evaluation rejected: Tests cover it?')).toBe('avaliação reprovou: Tests cover it?');
  expect(taskError('evaluation failed: judge (claude): no answer')).toBe('avaliação falhou: judge (claude): no answer');
});

test('the bar translates an account refusal only; any other error stays as the state holds it (#953)', () => {
  setLanguage('en');
  expect(barError('account copilot unreachable')).toBe('could not check the account chosen for Copilot: try again');
  expect(barError('workspace "api" não existe mais')).toBe('workspace "api" não existe mais');
});

test('a refused source action reads the action in the viewer\'s language, then the source\'s own words (#1075)', () => {
  const words = 'Something went wrong while executing your query on 2026-11-25T14:02:11Z. Please include `C3F2:1A2B:3C4D` when reporting this issue.';
  expect(taskError(`${SOURCE_ACTION_FAILED}archive · ${words}`)).toBe(`couldn't archive the task: ${words}`);
  expect(taskError(`${SOURCE_ACTION_FAILED}remove · nope`)).toBe('couldn\'t remove the task from the project: nope');
  expect(taskError(`${SOURCE_ACTION_FAILED}close · drafts cannot be closed`)).toBe('couldn\'t close the issue: drafts cannot be closed');
  expect(taskError(`${SOURCE_ACTION_FAILED}delete · a · b`)).toBe('couldn\'t delete the issue: a · b');
  setLanguage('pt');
  expect(taskError(`${SOURCE_ACTION_FAILED}archive · ${words}`)).toBe(`não foi possível arquivar a tarefa: ${words}`);
  expect(taskError(`${SOURCE_ACTION_FAILED}remove · nope`)).toBe('não foi possível remover a tarefa do projeto: nope');
  expect(taskError(`${SOURCE_ACTION_FAILED}close · nope`)).toBe('não foi possível fechar a issue: nope');
  expect(taskError(`${SOURCE_ACTION_FAILED}delete · nope`)).toBe('não foi possível excluir a issue: nope');
});

test('an unprefixed error, and a prefixed one with no known action, read as the state holds them (#1075)', () => {
  expect(taskError('must have admin rights')).toBe('must have admin rights');
  expect(taskError(`${SOURCE_ACTION_FAILED}move · x`)).toBe(`${SOURCE_ACTION_FAILED}move · x`);
  expect(taskError(`${SOURCE_ACTION_FAILED}archive`)).toBe(`${SOURCE_ACTION_FAILED}archive`);
});
