import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { StageChart } from '@/components/settings/StageChart';
import { setLanguage, t } from '@/i18n';
import { emptyStage, type StageDraft } from '@/lib/settings-stages';
import { emptyTransition, type TransitionDraft } from '@/lib/settings-transitions';
const FLOW = 'f';
const one = (stages: StageDraft[], transitions: TransitionDraft[] = []) => ({ flows: [{ id: FLOW, name: 'main' }], stages, transitions });

// Settings' chart (#134, 6b): a button per stage with its action's icon and summary, a pill per transition, both selectable.
const stage = (name: string, extra: Partial<StageDraft> = {}): StageDraft => ({ ...emptyStage(FLOW), name, ...extra });
beforeEach(() => setLanguage('pt'));

test('each stage is a pressed-or-not button with its summary; each transition a pill; a click selects either (#134)', async () => {
  const user = userEvent.setup();
  const stages = [stage('Build', { prompt: '/hive:build' }), stage('PR', { action: 'wait', conditions: ['approval'] })];
  const transitions = [emptyTransition(stages[0], stages), emptyTransition(stages[1], stages)];
  const onSelect = vi.fn();
  render(<StageChart stages={stages} transitions={transitions} flow={FLOW} comb={one(stages, transitions)} selection={{ kind: 'stage', id: stages[0].id }} defaultAgent="claude" onSelect={onSelect} />);
  expect(screen.getByRole('button', { name: /^Build/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: /^PR/ })).toHaveTextContent('aguarda aprovação');
  await user.click(screen.getByRole('button', { name: 'passou' }));
  expect(onSelect).toHaveBeenLastCalledWith({ kind: 'transition', id: transitions[1].id });
  await user.click(screen.getByRole('button', { name: /^PR/ }));
  expect(onSelect).toHaveBeenLastCalledWith({ kind: 'stage', id: stages[1].id });
  expect(screen.getByText('fim')).toBeInTheDocument(); // Settings keeps the end circle (#908)
  expect(screen.getByRole('button', { name: 'terminou' })).toBeInTheDocument(); // and every pill: the default path's selects its transition (#908)
});

test('a wait node shows the clock and names its conditions, the whole line in its title (#1187)', () => {
  const stages = [stage('PR', { action: 'wait' })];
  render(<StageChart stages={stages} transitions={[]} flow={FLOW} comb={one(stages)} selection={{ kind: 'stage', id: stages[0].id }} defaultAgent="claude" onSelect={vi.fn()} />);
  expect(screen.getByRole('button', { name: /^PR/ }).querySelector('svg.lucide-clock')).not.toBeNull();
  expect(screen.getByText('aguarda aprovação, CI e revisões').parentElement).toHaveAttribute('title', 'aguarda aprovação, CI e revisões');
});

test('an evaluate node shows the scale icon (#877)', () => {
  const stages = [stage('Eval', { action: 'evaluate' })];
  render(<StageChart stages={stages} transitions={[]} flow={FLOW} comb={one(stages)} selection={{ kind: 'stage', id: stages[0].id }} defaultAgent="claude" onSelect={vi.fn()} />);
  expect(screen.getByRole('button', { name: /^Eval/ }).querySelector('svg.lucide-scale')).not.toBeNull();
});

test('the canvas bleeds to the card body edges on a dotted 16px grid and scrolls sideways; the chart is centred and its nodes are 64px high, radius lg (#887)', () => {
  const stages = [stage('Build', { prompt: '/hive:build' })];
  render(<StageChart stages={stages} transitions={[]} flow={FLOW} comb={one(stages)} selection={{ kind: 'stage', id: stages[0].id }} defaultAgent="claude" onSelect={vi.fn()} />);
  const node = screen.getByRole('button', { name: /^Build/ });
  expect(node.style.height).toBe('64px');
  expect(node).toHaveClass('rounded-lg');
  const chart = node.parentElement as HTMLElement;
  expect(chart).toHaveClass('relative', 'mx-auto');
  const canvas = chart.parentElement as HTMLElement;
  expect(canvas).toHaveClass('-mx-5', 'overflow-x-auto', 'py-4');
  expect(canvas.style.backgroundSize).toBe('16px 16px');
});

test('an arrow into another flow ends in a <flow> · <stage> pill with its trigger pill on it, each selecting it; an arrow from another flow is an incoming pill naming where to edit it, lit with its stage (#691)', async () => {
  const user = userEvent.setup();
  const stages = [stage('Build', { prompt: '/b' }), stage('PR', { action: 'wait', conditions: ['approval'] })];
  const triage: StageDraft = { ...emptyStage('g'), name: 'Triage' };
  const out = { ...emptyTransition(stages[0], stages), to: triage.id };
  const into = { ...emptyTransition(triage, [triage]), to: stages[1].id };
  const comb = { flows: [{ id: FLOW, name: 'main' }, { id: 'g', name: 'bug' }], stages: [...stages, triage], transitions: [out, into] };
  const onSelect = vi.fn();
  render(<StageChart flow={FLOW} stages={stages} transitions={[out]} comb={comb} selection={{ kind: 'stage', id: stages[1].id }} defaultAgent="claude" onSelect={onSelect} />);
  const pill = screen.getByRole('button', { name: t('settings.transitions.outgoing', { route: 'Build → bug · Triage' }) });
  expect(pill).toHaveTextContent('bug · Triage');
  await user.click(pill);
  expect(onSelect).toHaveBeenLastCalledWith({ kind: 'transition', id: out.id });
  onSelect.mockClear();
  await user.click(screen.getByRole('button', { name: 'terminou' }));
  expect(onSelect).toHaveBeenLastCalledWith({ kind: 'transition', id: out.id });
  onSelect.mockClear();
  fireEvent.click(document.querySelector(`[data-crossing="${out.id}"]`) as Element);
  expect(onSelect).toHaveBeenLastCalledWith({ kind: 'transition', id: out.id });
  const incoming = screen.getByRole('img', { name: t('settings.transitions.incoming', { from: 'bug · Triage', when: t('settings.transitions.when.done'), flow: 'bug' }) });
  expect([incoming.tagName, incoming.textContent]).toEqual(['SPAN', 'bug · Triage']);
  expect(document.querySelector(`[data-crossing="${into.id}"]`)?.getAttribute('stroke')).toBe('var(--foreground)');
});

test('three transitions from PR to Build are one solid arrow whose pill lists them, each trigger selecting its own (#1188)', async () => {
  const user = userEvent.setup();
  const stages = [stage('Build', { prompt: '/b' }), stage('PR', { action: 'wait' })];
  const back = (when: TransitionDraft['when'], maxTries = ''): TransitionDraft => ({ ...emptyTransition(stages[1], stages, when), to: stages[0].id, maxTries });
  const transitions = [back('feedback'), back('ciFailed', '3'), back('changesRequested')];
  const onSelect = vi.fn();
  const { container } = render(<StageChart stages={stages} transitions={transitions} flow={FLOW} comb={one(stages, transitions)} selection={{ kind: 'stage', id: stages[0].id }} defaultAgent="claude" onSelect={onSelect} />);
  const arrows = container.querySelectorAll('[data-edge]');
  expect(arrows).toHaveLength(1);
  expect(arrows[0]).not.toHaveAttribute('stroke-dasharray');
  expect(screen.getByRole('button', { name: 'feedback' }).parentElement?.textContent).toBe('feedback · CI falhou · 3x · mudanças pedidas');
  for (const [k, name] of ['feedback', 'CI falhou · 3x', 'mudanças pedidas'].entries()) {
    await user.click(screen.getByRole('button', { name }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'transition', id: transitions[k].id });
  }
});
