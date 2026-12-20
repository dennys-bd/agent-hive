import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { PrMergeBox } from '@/components/PrMergeBox';
import { setLanguage } from '@/i18n';
import type { PrView } from '@/lib/pr-view';
import { APP_PR, AWAITED, type Awaiting, awaitingState, DOCS_PR, openPr, runOf } from './approval-state';
import { prData } from './pr-harness';

// What merging by hand does to a task awaiting approval, and the PR while its approval merges it (#1240).
beforeEach(() => setLanguage('pt'));
const THIRD = 'https://github.com/acme/site/pull/9';
const show = (setup: Awaiting, pr: Partial<PrView> = {}): HTMLElement => {
  document.body.innerHTML = '';
  render(<PrMergeBox pr={prData({ url: DOCS_PR, ...pr })} task={AWAITED} state={awaitingState(setup)} onSettled={vi.fn()} />);
  return screen.getByRole('region', { name: 'mergear' });
};

test('the note says what this merge does to the task, the tasks to create first (#1240)', () => {
  const pending = { decomposition: 'decomposition.md' };
  const notes: [Awaiting, string][] = [
    [{ prs: openPr(DOCS_PR) }, 'passa a tarefa para a próxima etapa'],
    [{ prs: openPr(DOCS_PR, APP_PR) }, 'a tarefa segue quando #517 também for mergeado'],
    [{ prs: openPr(DOCS_PR, APP_PR, THIRD) }, 'a tarefa segue quando os outros 2 PRs forem mergeados'],
    [{ onApprove: ['createTasks', 'merge'], result: pending, prs: openPr(DOCS_PR) }, 'só mergeia: a tarefa continua aguardando, com issues por criar'],
    [{ onApprove: ['createTasks'], result: pending, syncs: {} }, 'só mergeia: a tarefa continua aguardando, com tarefas por criar'],
    [{ onApprove: [] }, 'só mergeia: a tarefa continua aguardando sua aprovação'],
  ];
  for (const [setup, note] of notes) expect(show(setup)).toHaveTextContent(note);
});

test('while the approval merges: this PR has no button, the others have it off with the reason (#1240)', () => {
  expect(show({ merge: runOf('running', { state: 'merging' }) })).toHaveTextContent('mergeando…pela aprovação da tarefaa aprovação está mergeando os PRs da tarefa');
  expect(screen.queryByRole('button')).toBeNull();
  expect(show({ merge: runOf('running', { state: 'checks' }) })).toHaveTextContent('a aprovação está mergeando os PRs da tarefa');
  expect(screen.getByRole('button', { name: 'squash e merge' })).toBeDisabled();
});

test('merged by the approval says so; stopped by a conflict says where, with the merge back on GitHub\'s word (#1240)', () => {
  const run = runOf('running', { state: 'checks' });
  expect(show({ merge: run }, { url: APP_PR, state: 'merged' })).toHaveTextContent('mergeadosquash · agora, pela aprovação da tarefa');
  const conflict = runOf('refused', { state: 'refused', refusal: 'conflict', base: 'main' });
  expect(show({ merge: conflict }, { mergeState: 'conflicts' })).toHaveTextContent('conflitosa aprovação da tarefa parou aqui: em conflito com main');
});
