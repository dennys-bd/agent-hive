import { cleanup, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { Flow } from '@/components/Flow';
import { setLanguage } from '@/i18n';
import type { NextPicks } from '../../src/types';
import type { WithWork } from '../fixtures/work';
import { firstFlow } from './flow-of.js';
import { idle, stateOf, withPicks } from './picks-fixtures';

// The card's place among the automation's next picks (#1394).
const show = (tasks: WithWork[], places: NextPicks['places'] = {}): void => {
  const state = stateOf(tasks);
  render(withPicks(<Flow state={state} flow={firstFlow(state)} />, { places }));
};
const card = (n: number) => within(screen.getByText(`#${n} Task ${n}`).closest('li')!);
beforeEach(() => setLanguage('en'));

test('a task with a place says it where the state word was; one without keeps new (#1394)', () => {
  show([idle(1), idle(2)], { I1: 2 });
  expect(card(1).getByText('next · 2nd')).toHaveClass('text-muted-foreground');
  expect(card(1).queryByText('new')).not.toBeInTheDocument();
  expect(card(2).getByText('new')).toBeInTheDocument();
  expect(card(2).queryByText(/^next/)).not.toBeInTheDocument();
  cleanup();
  setLanguage('pt');
  show([idle(1)], { I1: 2 });
  expect(card(1).getByText('próxima · 2ª')).toBeInTheDocument();
});

test('the English ordinals (#1394)', () => {
  const places = [1, 2, 3, 4, 11, 12, 13, 21, 22];
  show(places.map((_, i) => idle(i + 1)), Object.fromEntries(places.map((place, i) => [`I${i + 1}`, place])));
  expect(places.map((_, i) => card(i + 1).getByText(/^next/).textContent)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd'].map((nth) => `next · ${nth}`));
});

test('a priority puts a chevron where the dot was, and the title says who put it there (#1394)', () => {
  show([idle(1, { priority: 1 }), idle(2, { priority: -1 })], { I1: 1, I2: 2 });
  const first = card(1).getByTitle('the 1st the automation starts · prioritized by you');
  expect(first).toHaveTextContent(/^next1st$/);
  expect(within(first).getByRole('img', { name: 'prioritized by you' })).toBeInTheDocument();
  expect(card(2).getByRole('img', { name: 'deprioritized by you' })).toBeInTheDocument();
  cleanup();
  setLanguage('pt');
  show([idle(1, { priority: 1 })], { I1: 2 });
  expect(card(1).getByTitle('a 2ª que a automação começa · priorizada por você')).toHaveTextContent(/^próxima2ª$/);
});

test('a priority without a place is the chevron alone, after the words the footer has (#1394)', () => {
  show([idle(1, { priority: -1 })]);
  const alone = card(1).getByTitle('deprioritized by you');
  expect(alone).toHaveTextContent(/^$/);
  expect(alone.previousElementSibling).toHaveTextContent('new');
});

test('the title offers dragging only when another card of the stage has a place too (#1394)', () => {
  show([idle(1), idle(2), idle(3, { stage: 'ship' })], { I1: 2, I2: 3, I3: 1 });
  expect(card(1).getByText('next · 2nd')).toHaveAttribute('title', 'the 2nd the automation starts · drag the card within its stage to change it · it also changes if another task moves on first');
  expect(card(3).getByText('next · 1st')).toHaveAttribute('title', 'the 1st the automation starts · it also changes if another task moves on first');
  cleanup();
  setLanguage('pt');
  show([idle(1), idle(2)], { I1: 1, I2: 2 });
  expect(card(1).getByText('próxima · 1ª')).toHaveAttribute('title', 'a 1ª que a automação começa · arraste o card na etapa para mudar · muda também se outra tarefa avançar de etapa antes');
});

test('the title offers no dragging beside a card with a priority alone: the priority goes over the stage\'s order (#1394)', () => {
  show([idle(1), idle(2, { priority: 1 })], { I1: 2, I2: 1 });
  expect(card(1).getByText('next · 2nd')).toHaveAttribute('title', 'the 2nd the automation starts · it also changes if another task moves on first');
});
