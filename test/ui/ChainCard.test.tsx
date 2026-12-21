import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type { EditResult } from '../../src/template-edit';
import { ChainCard } from '@/components/plugins/ChainCard';
import { setLanguage } from '@/i18n';
import type { FormVariable } from '@/lib/chain-draft';

// No variable defined in Settings: the form offers only the built-in workspace (decision 8)
const VARIABLES: FormVariable[] = [{ name: 'workspace', kind: 'list', values: ['agent-hive', 'hive-site'] }];
const REFUSED: EditResult = { ok: false, error: { line: 3, message: 'no' } };

beforeEach(() => setLanguage('pt'));

test('insert waits for a complete if, then sends its chain; a refusal shows its copy and keeps the card; Esc inside cancels (#322, decisions 8, 9, 12, 19, 20)', async () => {
  const user = userEvent.setup();
  const onInsert = vi.fn((): EditResult => REFUSED);
  const onClose = vi.fn();
  render(<ChainCard variables={VARIABLES} onInsert={onInsert} onClose={onClose} />);
  const card = screen.getByRole('region', { name: 'novo bloco condicional' });
  const insert = within(card).getByRole('button', { name: 'inserir' });
  expect(insert).toBeDisabled();
  expect(card).toHaveTextContent('nenhuma variável ainda: adicione uma em configurações');
  await user.click(within(card).getByRole('combobox', { name: 'variável' }));
  await user.click(await screen.findByRole('option', { name: 'workspace' }));
  await user.click(within(card).getByRole('combobox', { name: 'operador' }));
  await user.click(await screen.findByRole('option', { name: 'é' }));
  expect(insert).toBeDisabled();
  await user.click(within(card).getByRole('combobox', { name: 'valor' }));
  await user.click(await screen.findByRole('option', { name: 'hive-site' }));
  await user.click(insert);
  expect(onInsert).toHaveBeenCalledWith({ branches: [{ connective: 'and', terms: [{ variable: 'workspace', op: 'is', value: 'hive-site' }] }], else: false });
  expect(within(card).getByRole('alert')).toHaveTextContent('não foi possível mudar o texto');
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(card, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('the card shows its title, insert before cancel, and no "+ e / ou": a new block starts with one term (#492)', () => {
  render(<ChainCard variables={VARIABLES} onInsert={() => REFUSED} onClose={() => undefined} />);
  const card = screen.getByRole('region', { name: 'novo bloco condicional' });
  expect(within(card).getByText('novo bloco condicional')).toBeInTheDocument();
  expect(card).toHaveClass('border-dashed', 'border-faint', 'bg-card');
  expect(within(card).getAllByRole('button').map((b) => b.textContent).filter((name) => name === 'inserir' || name === 'cancelar')).toEqual(['inserir', 'cancelar']);
  expect(within(card).queryByRole('button', { name: '+ e / ou' })).not.toBeInTheDocument();
});

test('a condition on an integer takes a number and writes it bare (#1221)', async () => {
  const user = userEvent.setup();
  const onInsert = vi.fn((): EditResult => REFUSED);
  render(<ChainCard variables={[{ name: 'rounds', kind: 'integer', values: [] }]} onInsert={onInsert} onClose={() => undefined} />);
  const card = within(screen.getByRole('region', { name: 'novo bloco condicional' }));
  await user.click(card.getByRole('combobox', { name: 'variável' }));
  await user.click(await screen.findByRole('option', { name: 'rounds' }));
  await user.click(card.getByRole('combobox', { name: 'operador' }));
  expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['é==', 'não é!=', 'é maior que>']);
  await user.click(screen.getByRole('option', { name: 'é maior que' }));
  const value = card.getByRole('spinbutton', { name: 'valor' });
  fireEvent.change(value, { target: { value: '1.5' } });
  expect(card.getByRole('alert')).toHaveTextContent('precisa ser um número inteiro');
  expect(card.getByRole('button', { name: 'inserir' })).toBeDisabled();
  fireEvent.change(value, { target: { value: '0' } });
  await user.click(card.getByRole('button', { name: 'inserir' }));
  expect(onInsert).toHaveBeenCalledWith({ branches: [{ connective: 'and', terms: [{ variable: 'rounds', op: 'greaterThan', value: 0 }] }], else: false });
});
