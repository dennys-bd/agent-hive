import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { WorkspaceMaxWorkers } from '@/components/settings/WorkspaceMaxWorkers';
import { setLanguage } from '@/i18n';
import { emptyWorkspace } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';

// A workspace's own limit of workers (#1401): what the field says, and what it puts in the draft.
function Field({ first = '' }: { first?: string }) {
  const [row, setRow] = useState(() => ({ ...emptyWorkspace(), id: 'w1', name: 'hive', maxWorkers: first }));
  return (
    <>
      <WorkspaceMaxWorkers row={row} onChange={(patch) => setRow((r) => ({ ...r, ...patch }))} />
      <output>{row.maxWorkers}</output>
    </>
  );
}
const input = (): HTMLInputElement => screen.getByRole<HTMLInputElement>('spinbutton');
const draft = (): string | null => screen.getByRole('status').textContent;
// jsdom never reports badInput: a real browser gives an empty value and this flag for a text it cannot read as a number
const typeUnreadable = (): void => {
  Object.defineProperty(input(), 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(input(), { target: { value: '' } });
};
const deleteIt = (): void => {
  Reflect.deleteProperty(input(), 'validity');
  fireEvent.input(input(), { target: { value: '' } });
};

beforeEach(() => setLanguage('en'));
afterEach(() => setLanguage('en'));

const WORDS = [
  ['en', 'max. workers', 'no limit', 'at once on this workspace\'s tasks · empty = no limit · 0 = none starts on its own · a start by hand ignores it', 'no task of this workspace starts on its own · you can still start one by hand'],
  ['pt', 'máx. de workers', 'sem limite', 'ao mesmo tempo nas tarefas deste workspace · vazio = sem limite · 0 = nenhuma começa sozinha · iniciar à mão ignora o limite', 'nenhuma tarefa deste workspace começa sozinha · você ainda pode iniciar à mão'],
] as const;

test.each(WORDS)('the label, the placeholder and the hint, which at 0 gives its place to what 0 does (%s, #1401)', async (language, label, none, hint, zero) => {
  setLanguage(language);
  const user = userEvent.setup();
  render(<Field />);
  expect(screen.getByLabelText(label)).toBe(input());
  expect(input()).toHaveAttribute('placeholder', none);
  expect(input()).toHaveAccessibleDescription(hint);
  await user.type(input(), '0');
  expect(input()).toHaveAccessibleDescription(zero);
  expect(screen.getByText(zero)).toHaveClass('text-foreground');
  expect(screen.queryByText(hint)).not.toBeInTheDocument();
  await user.clear(input());
  expect(input()).toHaveAccessibleDescription(hint);
});

test('the search\'s anchor is the whole field, label included (#1401)', () => {
  render(<Field />);
  const field = document.getElementById(settingAnchor('settings.workspaces.maxWorkers', 'w1'));
  expect(field).toContainElement(screen.getByText('max. workers'));
  expect(field).toContainElement(input());
});

test('a saved wrong text is marked and keeps the hint; a right one is not marked (#1401)', () => {
  const { unmount } = render(<Field first="-1" />);
  expect(input()).toHaveAttribute('aria-invalid', 'true');
  expect(input()).toHaveAccessibleDescription(WORDS[0][3]);
  unmount();
  render(<Field first="2" />);
  expect(input()).toHaveValue(2);
  expect(input()).not.toHaveAttribute('aria-invalid');
});

test.each(['', '3'])('a text the browser cannot read, typed over "%s", is marked and never drafted as empty; deleting it is (#1401)', (first) => {
  render(<Field first={first} />);
  typeUnreadable();
  expect(input()).toHaveAttribute('aria-invalid', 'true');
  expect(draft()).not.toBe('');
  deleteIt();
  expect(input()).not.toHaveAttribute('aria-invalid');
  expect(draft()).toBe('');
});

test('a field back from another section with an unreadable text in the draft is marked, keeps the mark while the text is there, and clears on blur once empty (#1401)', () => {
  render(<Field first="?" />);
  expect(input()).toHaveValue(null);
  expect(input()).toHaveAttribute('aria-invalid', 'true');
  typeUnreadable();
  fireEvent.blur(input());
  expect(input()).toHaveAttribute('aria-invalid', 'true');
  Reflect.deleteProperty(input(), 'validity');
  fireEvent.blur(input());
  expect(input()).not.toHaveAttribute('aria-invalid');
  expect(draft()).toBe('');
});
