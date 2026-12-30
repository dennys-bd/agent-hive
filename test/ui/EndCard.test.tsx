import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { EndCard } from '@/components/settings/EndCard';
import type { StageSource } from '@/components/settings/StageEditor';
import { setLanguage } from '@/i18n';
import { endDraft, endFrom } from '@/lib/settings-end';
import { HIVE_ROW } from '@/lib/settings-stages';
import type { FlowEnd } from '../../src/types';

// #1393: the end's one configuration, under the stages card
const SOURCES: StageSource[] = [{ id: 'r1', name: 'board', type: 'github', options: ['Ready', 'Done'] }, HIVE_ROW];
const NONE: FlowEnd = { sources: {}, deleteActivity: false };
const setup = (initial: FlowEnd = NONE, sources = SOURCES) => {
  const onChange = vi.fn();
  function Harness() {
    const [end, setEnd] = useState(initial);
    return <EndCard end={end} sources={sources} onChange={(next) => { onChange(next); setEnd(next); }} />;
  }
  render(<Harness />);
  return { user: userEvent.setup(), last: (): FlowEnd => onChange.mock.lastCall?.[0] as FlowEnd };
};
beforeEach(() => setLanguage('pt'));

test('the card lists each source with its chips, hive included; adding, removing and the switch edit the draft (#1393)', async () => {
  const { user, last } = setup();
  expect(screen.getByRole('heading', { name: 'fim' })).toBeInTheDocument();
  const table = screen.getByRole('table', { name: 'nas sources, no fim' });
  expect(within(table).getByText('hive')).toBeInTheDocument();
  await user.click(within(table).getByRole('button', { name: 'adicionar ação: board, no fim' }));
  await user.click(screen.getByRole('menuitem', { name: 'fechar' }));
  expect(last()).toEqual({ sources: { r1: [{ type: 'close' }] }, deleteActivity: false });
  await user.click(screen.getByRole('switch', { name: 'excluir a atividade' }));
  expect(last()).toEqual({ sources: { r1: [{ type: 'close' }] }, deleteActivity: true });
  await user.click(within(table).getByRole('button', { name: 'remover fechar' }));
  expect(last()).toEqual({ sources: {}, deleteActivity: true });
});

test('with no source and the hive source off the card has no table, only the switch (#1393)', () => {
  setup(NONE, []);
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByRole('switch', { name: 'excluir a atividade' })).toBeInTheDocument();
});

test('the draft keys the end by row id, so a renamed source carries its entry; a removed one and an empty list are left out (#1393)', () => {
  const end: FlowEnd = { sources: { board: [{ type: 'archive' }], hive: [{ type: 'close' }] }, deleteActivity: true };
  const draft = endDraft(end, [{ id: 'r1', name: 'board' }]);
  expect(draft).toEqual({ sources: { r1: [{ type: 'archive' }], hive: [{ type: 'close' }] }, deleteActivity: true });
  expect(endFrom(draft, [{ id: 'r1', name: 'work' }])).toEqual({ sources: { work: [{ type: 'archive' }], hive: [{ type: 'close' }] }, deleteActivity: true });
  expect(endFrom({ ...draft, sources: { r1: [] } }, [])).toEqual({ sources: {}, deleteActivity: true });
  expect(endDraft(undefined, [])).toEqual(NONE);
});
