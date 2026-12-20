import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { stageEntries } from '@/components/settings/StageDetail';
import { StageEditor } from '@/components/settings/StageEditor';
import { setLanguage } from '@/i18n';
import { settingAnchor } from '@/lib/settings-search';
import { emptyStage, type StageDraft } from '@/lib/settings-stages';
import { emptyTransition, type TransitionDraft } from '@/lib/settings-transitions';
import { END, type Trigger } from '../../src/types';

// A wait stage's conditions list (#1187), over the stage editor that holds its draft: Build, then PR open, then Done; Triage is another flow's
beforeEach(() => setLanguage('pt'));

interface Flow { stages: StageDraft[]; transitions: TransitionDraft[] }
const stage = (name: string, extra: Partial<StageDraft> = {}): StageDraft => ({ ...emptyStage('f'), name, ...extra });
const BUILD = stage('Build', { prompt: '/b' });
const DONE = stage('Done', { action: 'deleteActivity' });
const TRIAGE: StageDraft = { ...emptyStage('g'), name: 'Triage' };
const PR = stage('PR', { action: 'wait' });
const exit = (when: Trigger, extra: Partial<TransitionDraft> = {}): TransitionDraft => ({ ...emptyTransition(PR, [BUILD, PR, DONE], when), ...extra });

async function setup(wait: Partial<StageDraft> = {}, transitions: TransitionDraft[] = []) {
  const user = userEvent.setup();
  const onChange = vi.fn<(flow: Flow) => void>();
  function Harness() {
    const [flow, setFlow] = useState<Flow>({ stages: [BUILD, { ...PR, ...wait }, DONE], transitions });
    return (
      <StageEditor
        flow="f" comb={{ flows: [{ id: 'f', name: 'main' }, { id: 'g', name: 'bug' }], stages: [...flow.stages, TRIAGE], transitions: flow.transitions }} stages={flow.stages} transitions={flow.transitions}
        sources={[]} agents={[{ agent: 'claude', available: true }]} defaultAgent="claude" commands={[]} workspaces={['hive']} onChange={(next) => { onChange(next); setFlow(next); }}
      />
    );
  }
  render(<Harness />);
  await user.click(screen.getByRole('button', { name: /^PR(?! →)/ })); // its node, not the pill of an arrow it sends to another flow
  return { user, onChange, last: (): Flow => (onChange.mock.lastCall as [Flow])[0] };
}
const list = () => within(screen.getByRole('group', { name: 'condições' }));
const condition = (name: string): HTMLElement => list().getByRole('switch', { name });

test('the four conditions show in order, the first three on, each with its hint; a switch keeps the saved order whatever is clicked first (#1187)', async () => {
  const { user, last } = await setup();
  expect(list().getAllByRole('switch').filter((s) => s.id.includes('-condition-')).map((s) => [s.getAttribute('aria-label'), s.getAttribute('aria-checked')]))
    .toEqual([['aprovação', 'true'], ['CI', 'true'], ['revisões', 'true'], ['merge', 'false']]);
  expect(list().getByText('você aprova ou manda feedback na tarefa')).toBeInTheDocument();
  expect(list().getByText('desmarcada: o merge não conta')).toBeInTheDocument();
  expect(list().getByRole('combobox', { name: 'quais checks' })).toBeInTheDocument();
  await user.click(condition('CI'));
  expect(list().queryByRole('combobox', { name: 'quais checks' })).not.toBeInTheDocument();
  expect(list().getByText('desmarcada: o CI não conta')).toBeInTheDocument();
  await user.click(condition('merge'));
  await user.click(condition('CI'));
  expect(last().stages[1].conditions).toEqual(['approval', 'ci', 'reviews', 'merge']);
});

test('a chip says the trigger, the way, the target and the tries, and opens its transition, which leads back to the stage (#1187)', async () => {
  const { user } = await setup({ conditions: ['approval', 'ci', 'reviews', 'merge'] }, [
    exit('feedback', { to: PR.id }), exit('ciFailed', { maxTries: '3' }), exit('changesRequested', { to: TRIAGE.id }), exit('merged', { to: END }), exit('passed'),
  ]);
  expect(list().getByRole('button', { name: 'feedback recomeça em PR' })).toHaveTextContent('feedback↺PR');
  expect(list().getByRole('button', { name: 'CI falhou volta para Build, 3 tentativas' })).toHaveTextContent('CI falhou↩Build3 tentativas');
  expect(list().getByRole('button', { name: 'mudanças pedidas vai para outro fluxo: bug · Triage' }).querySelector('svg.lucide-arrow-up-right')).not.toBeNull();
  expect(list().getByRole('button', { name: 'mergeado segue para fim' })).toHaveTextContent('mergeado→fim');
  expect(list().getByRole('button', { name: 'passou segue para Done' })).toHaveTextContent('quando todas as marcadas passam');
  await user.click(list().getByRole('button', { name: /^CI falhou/ }));
  expect(screen.getByRole('region', { name: 'PR → Build · CI falhou' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'voltar para PR' }));
  await user.click(list().getByRole('button', { name: /^passou/ }));
  expect(within(screen.getByRole('region', { name: 'PR → Done · passou' })).getByText('automática')).toBeInTheDocument();
});

test('an outcome with no transition says the task stops; + transição adds it to its own target and opens its editor (#1187)', async () => {
  const { user, last } = await setup();
  expect(list().getByText('CI falhou: sem transição, a tarefa para')).toBeInTheDocument();
  expect(list().getByText('sem transição, a tarefa para')).toBeInTheDocument(); // passou
  await user.click(list().getByRole('button', { name: '+ transição: CI falhou' }));
  expect(last().transitions).toMatchObject([{ from: PR.id, to: BUILD.id, when: 'ciFailed' }]);
  expect(screen.getByRole('region', { name: 'PR → Build · CI falhou' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'voltar para PR' }));
  await user.click(list().getByRole('button', { name: '+ transição: passou' }));
  expect(last().transitions.at(-1)).toMatchObject({ to: DONE.id, when: 'passed' });
});

test('merge on counts for passou until + mergeado adds its transition, with the list still open and the focus on its switch (#1187)', async () => {
  const { user, last } = await setup();
  await user.click(condition('merge'));
  expect(list().getByText('sem transição: conta para passou')).toBeInTheDocument();
  await user.click(list().getByRole('button', { name: '+ mergeado' }));
  expect(last().transitions).toMatchObject([{ to: DONE.id, when: 'merged' }]);
  expect(list().getByRole('button', { name: 'mergeado segue para Done' })).toBeInTheDocument();
  expect(condition('merge')).toHaveFocus();
});

test('a condition switched off with its transition left says how to save and opens it; on again, the line goes (#1187)', async () => {
  const { user } = await setup({}, [exit('ciFailed')]);
  expect(list().queryByRole('alert')).not.toBeInTheDocument();
  await user.click(condition('CI'));
  expect(list().getByRole('alert')).toHaveTextContent('CI falhou ainda tem transição: remova-a ou marque a condição para salvar · abrir a transição →');
  expect(list().getByRole('button', { name: /^CI falhou/ })).toHaveClass('border-destructive');
  await user.click(condition('CI'));
  expect(list().queryByRole('alert')).not.toBeInTheDocument();
  await user.click(condition('CI'));
  await user.click(list().getByRole('button', { name: 'abrir a transição →' }));
  expect(screen.getByRole('region', { name: 'PR → Build · CI falhou' })).toBeInTheDocument();
});

test('every condition off says one is needed, described only then (#1187)', async () => {
  const { user } = await setup({ conditions: ['approval'] });
  const group = screen.getByRole('group', { name: 'condições' });
  expect(group).not.toHaveAttribute('aria-describedby');
  await user.click(condition('aprovação'));
  expect(group).toHaveAccessibleDescription('marque pelo menos uma condição para salvar');
  expect(group).toHaveClass('border-destructive');
  await user.click(condition('CI'));
  expect(screen.queryByText('marque pelo menos uma condição para salvar')).not.toBeInTheDocument();
});

test('feedback back to the same stage warns while approval is on (#1187)', async () => {
  const { user } = await setup({}, [exit('feedback', { to: PR.id })]);
  const warning = 'o feedback volta para a própria etapa: nenhum agente o lê, e a espera só começa de novo';
  expect(list().getByText(warning)).toHaveAttribute('role', 'status');
  await user.click(condition('aprovação'));
  expect(list().queryByText(warning)).not.toBeInTheDocument();
});

test('a transition removed in its editor gives the focus back to its row: the switch, or + transição on passou (#1187)', async () => {
  const { user, last } = await setup({}, [exit('ciFailed'), exit('passed')]);
  await user.click(list().getByRole('button', { name: /^CI falhou/ }));
  await user.click(screen.getByRole('button', { name: 'remover transição' }));
  expect(last().transitions).toHaveLength(1);
  expect(condition('CI')).toHaveFocus();
  await user.click(list().getByRole('button', { name: /^passou/ }));
  await user.click(screen.getByRole('button', { name: 'remover transição' }));
  expect(list().getByRole('button', { name: '+ transição: passou' })).toHaveFocus();
});

test('the focus goes back once: a list drawn after another edit leaves it alone (#1187)', async () => {
  const { user } = await setup({}, [exit('passed')]);
  await user.click(list().getByRole('button', { name: /^passou/ }));
  await user.click(screen.getByRole('button', { name: 'remover transição' }));
  for (const action of [/^executar comandos/, /^aguardar/]) {
    fireEvent.click(screen.getByRole('combobox', { name: 'ação' }));
    fireEvent.click(await screen.findByRole('option', { name: action }));
  }
  expect(list().getByRole('button', { name: '+ transição: passou' })).not.toHaveFocus();
});

test('tries show on an automatic trigger alone, passou included: the ones typed before the trigger became feedback are never saved (#1187)', async () => {
  await setup({}, [exit('feedback', { maxTries: '3' }), exit('passed', { maxTries: '1' })]);
  expect(list().getByRole('button', { name: 'feedback volta para Build' })).not.toHaveTextContent('tentativa');
  expect(list().getByRole('button', { name: 'passou segue para Done, 1 tentativa' })).toHaveTextContent('1 tentativa');
});

test('the reviews row edits the repositories it leaves out, and keeps a refused one in the draft (#1187)', async () => {
  const { user, last } = await setup({ conditions: ['reviews'] });
  const field = list().getByRole('textbox', { name: 'exceto os repositórios' });
  await user.type(field, 'acme/site, docs{Enter}');
  expect(last().stages[1]).toMatchObject({ reviewsExcept: ['acme/site'], refusedRepository: 'docs' });
  expect(list().getByRole('alert')).toHaveTextContent('docs não é um repositório: use owner/nome ou grupo/subgrupo/nome');
});

test('the Settings search lands on a wait\'s conditions, and lists none of an agent\'s fields for it (#1187)', async () => {
  await setup();
  const anchors = stageEntries(PR).map((e) => e.anchor);
  expect(anchors).toContain(settingAnchor('settings.stages.conditions', PR.id));
  expect(anchors).not.toContain(settingAnchor('settings.stages.approval', PR.id));
  for (const anchor of anchors) expect(document.getElementById(anchor), anchor).not.toBeNull();
});

test('what approving does sits in the approval condition\'s row while it is on, and the search finds it there (#1240)', async () => {
  const { user, last } = await setup();
  const group = within(list().getByRole('group', { name: 'ao aprovar' }));
  await user.click(group.getByRole('switch', { name: 'cria tarefas' }));
  await user.click(group.getByRole('switch', { name: 'faz merge dos PRs' }));
  expect(group.getByRole('status')).toHaveTextContent('nesta ordem: cria as tarefas, abre o PR da decomposição e mergeia os PRs');
  expect(last().stages[1]).toMatchObject({ createsTasks: true, merges: true });
  expect(screen.getByRole('button', { name: /^PR(?! →)/ })).toHaveTextContent('cria e mergeia');
  const anchor = settingAnchor('settings.stages.onApprove.merge', PR.id);
  expect(document.getElementById(anchor)).not.toBeNull();
  expect(stageEntries(last().stages[1]).map((e) => e.anchor)).toContain(anchor);
  await user.click(condition('aprovação'));
  expect(list().queryByRole('group', { name: 'ao aprovar' })).not.toBeInTheDocument();
  expect(stageEntries(last().stages[1]).map((e) => e.anchor)).not.toContain(anchor);
});
