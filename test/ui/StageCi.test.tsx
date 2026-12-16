import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { StageCi } from '@/components/settings/StageCi';
import { setLanguage } from '@/i18n';
import { emptyStage, type StageDraft } from '@/lib/settings-form';
const FLOW = 'f';

beforeEach(() => setLanguage('pt'));

// The block over its own draft, as StageEditor holds it: every update is seen and applied
function Harness({ initial = {}, onUpdate }: { initial?: Partial<StageDraft>; onUpdate(patch: Partial<StageDraft>): void }) {
  const [stage, setStage] = useState<StageDraft>({ ...emptyStage(FLOW), action: 'wait', ...initial });
  return <StageCi id="s" stage={stage} onUpdate={(patch) => { onUpdate(patch); setStage((s) => ({ ...s, ...patch })); }} />;
}

test('a new wait starts on the branch\'s required checks, a 60m wait and the re-run off; the chips show only under só estes (#834)', async () => {
  const onUpdate = vi.fn();
  render(<Harness onUpdate={onUpdate} />);
  const which = screen.getByRole('combobox', { name: 'quais checks' });
  expect(which).toHaveTextContent('os obrigatórios da branch');
  expect(screen.queryByRole('textbox', { name: 'checks' })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'espera até' })).toHaveValue('60m');
  expect(screen.getByRole('switch', { name: 'executar de novo uma vez' })).not.toBeChecked();
  fireEvent.click(which);
  fireEvent.click(await screen.findByRole('option', { name: 'só estes' }));
  expect(onUpdate).toHaveBeenLastCalledWith({ ciChecks: 'list' });
  expect(screen.getByRole('textbox', { name: 'checks' })).toHaveAttribute('placeholder', 'nome ou padrão');
});

test('a typed check becomes a chip in the draft; a repeated one is refused there and stays typed; the last one removed says one is needed (#834, #1187)', async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn();
  render(<Harness initial={{ ciChecks: 'list' }} onUpdate={onUpdate} />);
  const field = screen.getByRole('textbox', { name: 'checks' });
  await user.type(field, ' build {Enter}');
  expect(onUpdate).toHaveBeenLastCalledWith({ checks: ['build'], refusedCheck: '' });
  await user.type(field, 'build{Enter}');
  expect(onUpdate).toHaveBeenLastCalledWith({ checks: ['build'], refusedCheck: 'build' });
  await user.clear(field);
  await user.click(screen.getByRole('button', { name: 'remover build' }));
  expect(onUpdate).toHaveBeenLastCalledWith({ checks: [], refusedCheck: '' });
  expect(screen.getByRole('alert')).toHaveTextContent('escolha ao menos um check em só estes');
});

test('there is no de onde; one note says what a failure is and where its logs go (#1187)', () => {
  render(<Harness onUpdate={vi.fn()} />);
  expect(screen.queryByText('de onde')).not.toBeInTheDocument();
  expect(screen.getByText('re-run dos jobs que falharam antes de dar falhou, para checks instáveis')).toBeInTheDocument();
  expect(screen.getByText('esgotar o tempo = CI falhou · sem PR aberto ou sem checks no commit, a condição espera · nome, link e o fim do log de quem falhou entram em {result.ci.output}')).toBeInTheDocument();
});

test('an emptied espera até means no limit; the switch turns the re-run on (#834)', async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn();
  render(<Harness onUpdate={onUpdate} />);
  const wait = screen.getByRole('textbox', { name: 'espera até' });
  await user.clear(wait);
  expect(onUpdate).toHaveBeenLastCalledWith({ timeout: '' });
  expect(wait).toHaveAttribute('placeholder', 'sem limite');
  await user.click(screen.getByRole('switch', { name: 'executar de novo uma vez' }));
  expect(onUpdate).toHaveBeenLastCalledWith({ rerunOnce: true });
});

test('fila até starts on 30m for a new wait, empties to no limit and takes a typed limit (#598)', async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn();
  render(<Harness onUpdate={onUpdate} />);
  const queue = screen.getByRole('textbox', { name: 'fila até' });
  expect(queue).toHaveValue('30m');
  expect(queue).toHaveAttribute('placeholder', 'sem limite');
  await user.clear(queue);
  expect(onUpdate).toHaveBeenLastCalledWith({ queueTimeout: '' });
  await user.type(queue, '2h');
  expect(onUpdate).toHaveBeenLastCalledWith({ queueTimeout: '2h' });
});

test('a saved wait without a queue limit shows fila até empty (#598)', () => {
  render(<Harness initial={{ queueTimeout: '' }} onUpdate={vi.fn()} />);
  expect(screen.getByRole('textbox', { name: 'fila até' })).toHaveValue('');
});
