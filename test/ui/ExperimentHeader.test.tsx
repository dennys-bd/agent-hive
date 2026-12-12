import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type BenchmarkSlots, useBenchmark } from '@/components/benchmark/benchmark-dock';
import { ExperimentHeader } from '@/components/benchmark/ExperimentHeader';
import { setLanguage } from '@/i18n';
import type { Experiment } from '../../src/types';
import { ASLEEP, DONE, DRAFT, EXPERIMENTS, MCP_DRAFT, RUNNING, SLEEPY, stubBenchmarkFetch } from './benchmark-fixtures';

function Head({ experiment, list = EXPERIMENTS, slots }: { experiment: Experiment; list?: Experiment[]; slots?: BenchmarkSlots }) {
  const benchmark = useBenchmark(list, slots);
  return <ExperimentHeader benchmark={benchmark} experiment={experiment} />;
}

beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

test('the chip and the mono line per status and creator (#461)', () => {
  const { rerender } = render(<Head experiment={RUNNING} />);
  expect(screen.getByText('executando · rodada 2/3')).toHaveClass('text-working');
  expect(screen.getByText(RUNNING.id).parentElement).toHaveTextContent(`${RUNNING.id} · baseline a42b2fc · criado por claude · opus via mcp`);
  expect(screen.getByText(RUNNING.id).parentElement).toHaveClass('font-mono');
  rerender(<Head experiment={{ ...RUNNING, status: 'sleeping' }} />);
  expect(screen.getByText('dormindo · rodada 2/3')).toBeInTheDocument();
  rerender(<Head experiment={DRAFT} />);
  expect(screen.getByText('rascunho')).toBeInTheDocument();
  expect(screen.getByText(/· criado por você$/)).toBeInTheDocument();
  rerender(<Head experiment={MCP_DRAFT} />);
  expect(screen.getByText(/· criado por claude via mcp$/)).toBeInTheDocument();
  rerender(<Head experiment={DONE} />);
  expect(screen.getByText('concluído')).toBeInTheDocument();
  rerender(<Head experiment={{ ...RUNNING, status: 'cancelled' }} />);
  expect(screen.getByText('cancelado · rodada 2/3')).toHaveClass('text-muted-foreground'); // #1122: where it stopped
});

test('dormir sits only while running and opens Dormir experimento; awake, the state\'s action renders (#461, #468, #1101)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Head experiment={SLEEPY} />);
  expect(screen.getByRole('button', { name: 'parar após a rodada' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'dormir' }));
  expect(await screen.findByRole('alertdialog', { name: 'Dormir experimento' })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  rerender(<Head experiment={DRAFT} />);
  expect(screen.queryByRole('button', { name: 'dormir' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'executar' })).toBeInTheDocument();
});

test("asleep: the moon chip, no dormir, and acordar in the actions' place, opening Acordar experimento (#468)", async () => {
  const user = userEvent.setup();
  render(<Head experiment={ASLEEP} />);
  expect(screen.getByText('dormindo · rodada 2/3')).toHaveClass('border-empty');
  expect(screen.queryByRole('button', { name: 'dormir' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'parar após a rodada' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'acordar' }));
  expect(await screen.findByRole('alertdialog', { name: 'Acordar experimento' })).toBeInTheDocument();
});

test("the header's duplicar opens Duplicar experimento for this experiment (#461)", async () => {
  const user = userEvent.setup();
  const calls = stubBenchmarkFetch();
  render(<Head experiment={RUNNING} />);
  await user.click(screen.getByRole('button', { name: 'duplicar' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Duplicar experimento' });
  await user.click(within(dialog).getByRole('button', { name: 'duplicar' }));
  await waitFor(() => expect(calls[0]?.body).toEqual({ kind: 'duplicate', of: RUNNING.id }));
});

test('the running chip reads rodada 1/N once the first round started, and says it stops after this round once asked; sleeping keeps its own (#465)', () => {
  const started: Experiment = { ...DRAFT, status: 'running', rounds: [{ n: 1, startedAt: '2026-10-22T10:30:00', runs: [] }] };
  const { rerender } = render(<Head experiment={started} />);
  expect(screen.getByText('executando · rodada 1/3')).toHaveClass('text-working');
  rerender(<Head experiment={{ ...RUNNING, stopAfterRound: true }} />);
  expect(screen.getByText('executando · rodada 2/3 · para após esta rodada')).toHaveClass('text-working');
  rerender(<Head experiment={{ ...RUNNING, status: 'sleeping', stopAfterRound: true }} />);
  expect(screen.getByText('dormindo · rodada 2/3')).toBeInTheDocument();
});

test("the header's controls opt out of the window header's drag region, so their clicks reach them (#535)", () => {
  const { container } = render(<Head experiment={RUNNING} />);
  expect(container.firstElementChild).toHaveClass('[&_:is(button,input)]:[-webkit-app-region:no-drag]');
});

test('the id is its own span out of the drag region, selected whole by one click; baseline and creator stay in the line (#1150)', () => {
  render(<Head experiment={RUNNING} />);
  const id = screen.getByText(RUNNING.id);
  expect(id).toHaveClass('[-webkit-app-region:no-drag]', 'select-all');
  expect(id.parentElement).toHaveTextContent(`${RUNNING.id} · baseline a42b2fc · criado por claude · opus via mcp`);
});
