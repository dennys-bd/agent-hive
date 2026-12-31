import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StatusBox } from '@/components/DetailSections';
import { setLanguage } from '@/i18n';
import type { EffectiveLimits, StartHold, State, UsageRule, Worker } from '../../src/types';
import { bareTask, type WithWork } from '../fixtures/work';
import { idle, LIMITS, stateOf, withPicks } from './picks-fixtures';

// The details' box of a task the automation starts next, or does not start (#1394).
interface Shown { task?: WithWork; others?: WithWork[]; extra?: Partial<State>; limits?: EffectiveLimits; place?: number; onOpenTask?(id: string): void }
const show = (holds: StartHold[], { task = idle(1), others = [], extra, limits, place, onOpenTask }: Shown = {}) => {
  const state = stateOf([task, ...others], extra);
  const picks = place === undefined ? { holds: { I1: holds } } : { places: { I1: place } };
  const { unmount } = render(withPicks(<StatusBox task={bareTask(task)} state={state} isActivity={false} onOpenTask={onOpenTask} />, picks, limits));
  return { box: screen.getByRole('region'), unmount };
};
const RULE: UsageRule = { source: 'month', percent: 20, stage: 'build', maxWorkers: 1, agent: 'codex' };
const GLOBAL: UsageRule = { source: 'week', percent: 90, maxWorkers: 0 };
const capped = (maxWorkers?: number): Partial<State> => {
  const { flows, stages } = stateOf([]);
  const limited = stages.map((s) => (s.name === 'build' && maxWorkers !== undefined ? { ...s, maxWorkers } : s));
  return { stages: limited, flows: flows.map((f) => ({ ...f, stages: limited })) };
};
const busy = (count: number): Worker[] => Array.from({ length: count }, (_, i) => ({ id: `w${i}`, status: 'working' as const }));
const minutes = (n: number): string => new Date(Date.now() + n * 60_000 - 5_000).toISOString();

const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('en'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const ruled: EffectiveLimits = { ...LIMITS, stageCaps: { build: 1 }, stageCapRules: { build: [RULE] } };
const CASES: [string, StartHold, Shown, string, string][] = [
  ['auto off', { kind: 'autoOff' }, {}, 'start on its own is off for this task.', 'começar sozinho está desligado nesta tarefa.'],
  ['no workspace', { kind: 'noWorkspace' }, {}, 'no workspace: the Hive does not know where to run it.', 'sem workspace: o Hive não sabe onde executar.'],
  ['delay', { kind: 'delay', dueAt: minutes(12) }, { extra: { ...capped(), stages: capped().stages!.map((s) => ({ ...s, after: '30m' })) } }, 'the stage waits 30 min after a task enters it. 12 min left.', 'a etapa espera 30 min depois que a tarefa entra. faltam 12 min.'],
  ['delay, no poll yet', { kind: 'delay' }, { extra: { stages: capped().stages!.map((s) => ({ ...s, after: '12h' })) } }, 'the stage waits 12h after a task enters it.', 'a etapa espera 12h depois que a tarefa entra.'],
  ['stage limit', { kind: 'stageLimit', used: 2, ahead: 0, limit: 2 }, { extra: capped(2) }, 'limit of stage build: 2 of 2 in use.', 'limite da etapa build: 2 de 2 em uso.'],
  ['stage limit, one ahead', { kind: 'stageLimit', used: 1, ahead: 1, limit: 2 }, { extra: capped(2) }, 'limit of stage build: 1 of 2 in use. 1 task ahead will take the rest.', 'limite da etapa build: 1 de 2 em uso. 1 tarefa à frente vai ocupar o resto.'],
  ['stage limit, two ahead', { kind: 'stageLimit', used: 1, ahead: 2, limit: 3 }, { extra: capped(3) }, 'limit of stage build: 1 of 3 in use. 2 tasks ahead will take the rest.', 'limite da etapa build: 1 de 3 em uso. 2 tarefas à frente vão ocupar o resto.'],
  ['stage limit by a rule', { kind: 'stageLimit', used: 1, ahead: 0, limit: 1 }, { extra: capped(2), limits: ruled }, 'limit of stage build: 1 of 1 in use. the usual is 2; the rule 30 days ≥ 20% · codex lowered it.', 'limite da etapa build: 1 de 1 em uso. o normal é 2; a regra 30 dias ≥ 20% · codex baixou.'],
  ['stage limit by a rule, none of its own', { kind: 'stageLimit', used: 1, ahead: 0, limit: 1 }, { extra: capped(), limits: ruled }, 'limit of stage build: 1 of 1 in use. the usual is no limit; the rule 30 days ≥ 20% · codex lowered it.', 'limite da etapa build: 1 de 1 em uso. o normal é sem limite; a regra 30 dias ≥ 20% · codex baixou.'],
  ['workspace limit', { kind: 'workspaceLimit', workspace: 'site', used: 1, ahead: 0, limit: 1 }, {}, 'limit of workspace site: 1 of 1 in use.', 'limite do workspace site: 1 de 1 em uso.'],
  ['workspace limit, one ahead', { kind: 'workspaceLimit', workspace: 'site', used: 1, ahead: 1, limit: 2 }, {}, 'limit of workspace site: 1 of 2 in use. 1 task ahead will take the rest.', 'limite do workspace site: 1 de 2 em uso. 1 tarefa à frente vai ocupar o resto.'],
  ['workspace limit, two ahead', { kind: 'workspaceLimit', workspace: 'site', used: 1, ahead: 2, limit: 3 }, {}, 'limit of workspace site: 1 of 3 in use. 2 tasks ahead will take the rest.', 'limite do workspace site: 1 de 3 em uso. 2 tarefas à frente vão ocupar o resto.'],
  ['signal, tree', { kind: 'signal', effect: 'newTasksFromTree' }, { limits: { ...LIMITS, signal: 'yellow' } }, 'signal yellow: a new task starts only from a started tree.', 'sinal yellow: tarefa nova só começa se for de uma árvore iniciada.'],
  ['signal, red\'s default row', { kind: 'signal', effect: 'noNewTasks' }, { limits: { ...LIMITS, signal: 'red' } }, 'signal red: no task starts or resumes.', 'sinal red: nenhuma tarefa começa nem é retomada.'],
  ['signal, a row that only holds new tasks', { kind: 'signal', effect: 'noNewTasks' }, { limits: { ...LIMITS, signal: 'yellow' }, extra: { signals: { ...stateOf([]).signals, yellow: { newTasks: 'never', started: 'resumeAndContinue', workerless: true } } } }, 'signal yellow: no new task starts.', 'sinal yellow: nenhuma tarefa nova começa.'],
  ['signal, a row that only holds started tasks', { kind: 'signal', effect: 'noResume' }, { limits: { ...LIMITS, signal: 'yellow' }, extra: { signals: { ...stateOf([]).signals, yellow: { newTasks: 'always', started: 'continueOnly', workerless: true } } } }, 'signal yellow: a started task does not resume.', 'sinal yellow: tarefa já iniciada não é retomada.'],
  ['budget, the hour', { kind: 'budget', window: 'hour', used: 2_000_000, limit: 2_000_000 }, {}, 'token budget spent: 2.0M of 2.0M in the last hour. nothing starts until that use drops.', 'orçamento de tokens estourado: 2.0M de 2.0M na última hora. nada começa até esse uso baixar.'],
  ['budget, the day', { kind: 'budget', window: 'day', used: 900, limit: 800 }, {}, 'token budget spent: 900 of 800 in the last 24 hours. nothing starts until that use drops.', 'orçamento de tokens estourado: 900 de 800 nas últimas 24 horas. nada começa até esse uso baixar.'],
  ['worker limit', { kind: 'workerLimit' }, { extra: { maxConcurrent: 0 } }, 'the worker limit is 0.', 'o limite de workers é 0.'],
  ['worker limit by a rule', { kind: 'workerLimit' }, { limits: { ...LIMITS, maxWorkers: 0, capRules: [GLOBAL] } }, 'the worker limit is 0. the usual is 5; the rule week ≥ 90% lowered it.', 'o limite de workers é 0. o normal é 5; a regra semana ≥ 90% baixou.'],
];

test.each(CASES)('one hold, %s: its sentence in both languages (#1394)', (_name, hold, shown, en, pt) => {
  const english = show([hold], shown);
  expect(within(english.box).getByText(en)).toBeInTheDocument();
  english.unmount();
  setLanguage('pt');
  expect(within(show([hold], shown).box).getByText(pt)).toBeInTheDocument();
});

test('the box\'s word says who must act: on its own for auto off and no workspace, yet for the rest; the stage and the neutral colour stay (#1394)', () => {
  const words: [StartHold[], string, string][] = [
    [[{ kind: 'autoOff' }], 'does not start on its own', 'não começa sozinha'],
    [[{ kind: 'noWorkspace' }], 'does not start on its own', 'não começa sozinha'],
    [[{ kind: 'workerLimit' }], 'does not start yet', 'não começa ainda'],
  ];
  for (const [holds, en, pt] of words) {
    for (const [language, word, stage] of [['en', en, 'stage build'], ['pt', pt, 'etapa build']] as const) {
      setLanguage(language);
      const { box, unmount } = show(holds);
      expect(box).toHaveAccessibleName(word);
      expect(box).toHaveClass('border-empty');
      expect(within(box).getByText(word)).toHaveClass('text-muted-foreground');
      expect(within(box).getByText(stage)).toBeInTheDocument();
      unmount();
    }
  }
});

test('a task with a place says how many start before it and how many workers are busy, with the rule that lowered the limit (#1394)', () => {
  const extra = { workers: busy(5) };
  const lowered: EffectiveLimits = { ...LIMITS, maxWorkers: 2, capRules: [{ ...GLOBAL, maxWorkers: 2 }] };
  const cases: [number, Shown, string, string][] = [
    [1, { extra }, 'starts when a worker frees: 5 of 5 busy.', 'começa quando um worker liberar: 5 de 5 ocupados.'],
    [2, { extra }, 'starts after 1 other, when a worker frees: 5 of 5 busy.', 'começa depois de 1 outra, quando um worker liberar: 5 de 5 ocupados.'],
    [4, { extra }, 'starts after 3 others, when a worker frees: 5 of 5 busy.', 'começa depois de 3 outras, quando um worker liberar: 5 de 5 ocupados.'],
    [1, { extra: { workers: busy(2) }, limits: lowered }, 'starts when a worker frees: 2 of 2 busy. the usual is 5; the rule week ≥ 90% lowered it.', 'começa quando um worker liberar: 2 de 2 ocupados. o normal é 5; a regra semana ≥ 90% baixou.'],
  ];
  for (const [place, shown, en, pt] of cases) {
    for (const [language, word, says] of [['en', 'next', en], ['pt', 'próxima', pt]] as const) {
      setLanguage(language);
      const { box, unmount } = show([], { ...shown, place });
      expect(box).toHaveAccessibleName(word);
      expect(within(box).getByText(says)).toBeInTheDocument();
      unmount();
    }
  }
});

test('blocked names every open blocker, the inherited ones included, and links the ones in the list (#1394)', async () => {
  const user = userEvent.setup();
  const onOpenTask = vi.fn();
  const base = idle(1);
  const task: WithWork = { ...base, item: { ...base.item, blockedBy: ['2', 'acme/app#7'], inheritedBlockedBy: [{ id: '3', via: '9' }], blockers: { blockedBy: [{ id: '2', title: 'Sign the build', state: 'open' }, { id: 'acme/app#7', title: 'Elsewhere', state: 'open' }], blocking: [] } } };
  const { box, unmount } = show([{ kind: 'blocked' }], { task, others: [idle(2), idle(3)], onOpenTask });
  expect(within(box).getByText(/^blocked by/)).toHaveTextContent('blocked by #2 Sign the build, acme/app#7 Elsewhere, #3 (via #9) Task 3.');
  expect(within(box).queryByRole('button', { name: 'acme/app#7' })).not.toBeInTheDocument();
  await user.click(within(box).getByRole('button', { name: '#2' }));
  await user.click(within(box).getByRole('button', { name: '#3 (via #9)' }));
  expect(onOpenTask.mock.calls).toEqual([['I2'], ['I3']]);
  unmount();
  setLanguage('pt');
  expect(within(show([{ kind: 'blocked' }], { task }).box).getByText(/^bloqueada por/)).toHaveTextContent('bloqueada por #2 Sign the build, acme/app#7 Elsewhere, #3 (via #9).');
});

test('one more hold follows on the same line, several become a list; the first one is what the user must do (#1394)', () => {
  const holds: StartHold[] = [{ kind: 'autoOff' }, { kind: 'stageLimit', used: 2, ahead: 0, limit: 2 }, { kind: 'workerLimit' }];
  const two = show(holds.slice(0, 2));
  expect(within(two.box).getByText('start on its own is off for this task.')).toBeInTheDocument();
  expect(within(two.box).getByText('and also: limit of stage build: 2 of 2 in use.')).toBeInTheDocument();
  expect(within(two.box).queryByRole('list')).not.toBeInTheDocument();
  two.unmount();
  setLanguage('pt');
  const three = show(holds);
  expect(within(three.box).getByText('e ainda:')).toBeInTheDocument();
  expect(within(three.box).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['limite da etapa build: 2 de 2 em uso', 'o limite de workers é 0']);
});

test('turn on posts auto, choose workspace posts the one picked, and both show when both hold (#1394)', async () => {
  const user = userEvent.setup();
  const { box, unmount } = show([{ kind: 'autoOff' }, { kind: 'noWorkspace' }]);
  await user.click(within(box).getByRole('button', { name: 'turn on' }));
  expect(fetchMock).toHaveBeenLastCalledWith('/tasks/I1/auto', expect.objectContaining({ method: 'POST', body: JSON.stringify({ auto: true }) }));
  within(box).getByRole('button', { name: 'choose workspace…' }).focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('menuitem', { name: 'site' }));
  expect(fetchMock).toHaveBeenLastCalledWith('/tasks/I1/workspace', expect.objectContaining({ method: 'POST', body: JSON.stringify({ workspace: 'site' }) }));
  unmount();
  setLanguage('pt');
  const names = within(show([{ kind: 'autoOff' }, { kind: 'noWorkspace' }]).box).getAllByRole('button').map((b) => b.textContent);
  expect(names).toEqual(['ligar', 'escolher workspace…']);
});

test('choose workspace is off, saying why, while the task has a worktree: its route refuses the change (#1394)', () => {
  const { box } = show([{ kind: 'noWorkspace' }], { task: idle(1, { workspace: 'gone', worktree: '/w/1' }) });
  expect(within(box).getByRole('button', { name: 'choose workspace…' })).toBeDisabled();
  expect(within(box).getByText('delete the activity first')).toBeInTheDocument();
});

test('a hold the user cannot fix from there has no button, and a task with neither keeps its box (#1394)', () => {
  const { box, unmount } = show([{ kind: 'workerLimit' }]);
  expect(within(box).queryByRole('button')).not.toBeInTheDocument();
  unmount();
  const state = stateOf([idle(1)]);
  render(withPicks(<StatusBox task={bareTask(idle(1))} state={state} isActivity={false} />, {}));
  expect(screen.getByRole('region', { name: 'new' })).toBeInTheDocument();
});
