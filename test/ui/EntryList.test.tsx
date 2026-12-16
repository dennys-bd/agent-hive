import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { type Entries, EntryList } from '@/components/settings/EntryList';
import { setLanguage } from '@/i18n';
import type { EntryKind } from '@/lib/settings-wait';

// A wait's typed list (#1187), over a draft as the stage holds it
beforeEach(() => setLanguage('pt'));

interface Options { initial?: Partial<Entries>; kind?: EntryKind; empty?: string; isRefused?: boolean }
function setup({ initial = {}, kind = 'repository', empty, isRefused }: Options = {}) {
  const onChange = vi.fn();
  function Harness() {
    const [entries, setEntries] = useState<Entries>({ list: [], refused: '', ...initial });
    const [isOpen, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(!isOpen)}>outra etapa</button>
        {isOpen && <EntryList id="e" label="lista" hint="dica" placeholder="nome" kind={kind} empty={empty} isRefused={isRefused} entries={entries} onChange={(next) => { onChange(next); setEntries(next); }} />}
      </>
    );
  }
  render(<Harness />);
  return { user: userEvent.setup(), onChange, field: (): HTMLElement => screen.getByRole('textbox', { name: 'lista' }) };
}
const INVALID = 'site não é um repositório: use owner/nome ou grupo/subgrupo/nome';

test('Enter, a comma and leaving the field each add what was typed; a pasted list adds every entry (#1187)', async () => {
  const { user, onChange, field } = setup();
  await user.type(field(), ' acme/site {Enter}');
  expect(onChange).toHaveBeenLastCalledWith({ list: ['acme/site'], refused: '' });
  await user.type(field(), 'acme/api,');
  expect(onChange).toHaveBeenLastCalledWith({ list: ['acme/site', 'acme/api'], refused: '' });
  await user.click(field());
  await user.paste('a/b, c/d');
  await user.tab();
  expect(onChange).toHaveBeenLastCalledWith({ list: ['acme/site', 'acme/api', 'a/b', 'c/d'], refused: '' });
  expect(field()).toHaveValue('');
  onChange.mockClear();
  await user.click(field());
  await user.tab();
  expect(onChange).not.toHaveBeenCalled();
});

test('a matrix job\'s name keeps the comma in its parentheses, typed or pasted (#1187)', async () => {
  const { user, onChange, field } = setup({ kind: 'check' });
  await user.type(field(), 'test (ubuntu-latest, 20),');
  expect(onChange).toHaveBeenLastCalledWith({ list: ['test (ubuntu-latest, 20)'], refused: '' });
  await user.paste('test (macos-latest, 20)');
  await user.tab();
  expect(onChange).toHaveBeenLastCalledWith({ list: ['test (ubuntu-latest, 20)', 'test (macos-latest, 20)'], refused: '' });
});

test('a refused entry stays typed with its message, survives the stage being closed and opened, and typing clears it (#1187)', async () => {
  const { user, onChange, field } = setup();
  await user.type(field(), 'acme/site, site{Enter}');
  expect(onChange).toHaveBeenLastCalledWith({ list: ['acme/site'], refused: 'site' });
  expect(field()).toHaveValue('site');
  expect(field()).toBeInvalid();
  expect(field()).toHaveAccessibleDescription(`${INVALID} dica`);
  expect(screen.getByRole('alert')).toHaveTextContent(INVALID);
  await user.click(screen.getByRole('button', { name: 'outra etapa' }));
  await user.click(screen.getByRole('button', { name: 'outra etapa' }));
  expect(field()).toHaveValue('site');
  expect(screen.getByRole('alert')).toHaveTextContent(INVALID);
  await user.type(field(), 's');
  expect(onChange).toHaveBeenLastCalledWith({ list: ['acme/site'], refused: '' });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(field()).toBeValid();
});

test('x removes an entry and gives the field the focus; a repeated one is refused (#1187)', async () => {
  const { user, onChange, field } = setup({ initial: { list: ['acme/site', 'acme/api'] } });
  await user.type(field(), 'ACME/Site{Enter}');
  expect(screen.getByRole('alert')).toHaveTextContent('ACME/Site já está na lista');
  await user.click(screen.getByRole('button', { name: 'remover acme/api' }));
  expect(onChange).toHaveBeenLastCalledWith({ list: ['acme/site'], refused: 'ACME/Site' });
  expect(field()).toHaveFocus();
});

test('an empty list says so once its last entry is removed or a save was refused, not before, and never a list that may be empty (#1187)', async () => {
  const { user } = setup({ kind: 'check', empty: 'escolha um', initial: { list: ['build'] } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'remover build' }));
  expect(screen.getByRole('alert')).toHaveTextContent('escolha um');
});

test('a refused save shows the empty message; without one an empty list is fine (#1187)', async () => {
  setup({ kind: 'check', empty: 'escolha um', isRefused: true });
  expect(screen.getByRole('alert')).toHaveTextContent('escolha um');
  setup({ isRefused: true });
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});
