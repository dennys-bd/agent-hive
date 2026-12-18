import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { parseTemplate, type VariableValue } from '../../src/template';
import type { EditResult } from '../../src/template-edit';
import type { LintAnnotation } from '../../src/template-lint';
import { VariableForm } from '@/components/plugins/VariableForm';
import { VariableList } from '@/components/plugins/VariableList';
import { type MessageKey, setLanguage } from '@/i18n';
import { acceptedWords, numberOf } from '@/lib/integer-variable';

// An integer variable in the variables panel (#1221)
const TEXT = '---\nvariables:\n  rounds: { type: integer, min: 0, max: 5, default: 2 }\n  quick: { default: x }\n  team: { type: integer, required: true }\n---\n{{ rounds }} {{ quick }} {{ team }}\n';
const ONLY = 'only in this template';

function show(name: string | undefined, saved: Record<string, VariableValue> = {}, globals: Record<string, VariableValue> = {}) {
  const onApply = vi.fn((_result: EditResult): MessageKey | undefined => undefined);
  const onWorkspaceValue = vi.fn(async (_workspace: string, _name: string, _value: VariableValue | undefined) => undefined);
  const onGlobalValue = vi.fn(async (_name: string, _value: VariableValue | undefined) => undefined);
  const onClose = vi.fn();
  const variable = parseTemplate(TEXT).variables.find((v) => v.name === name);
  render(<VariableForm text={TEXT} workspaces={['app']} variable={variable} values={{ app: saved }} globals={globals} onApply={onApply} onWorkspaceValue={onWorkspaceValue} onGlobalValue={onGlobalValue} onClose={onClose} />);
  return { onApply, onWorkspaceValue, onGlobalValue, onClose };
}
const form = () => within(screen.getByRole('form'));
const number = (name: string): HTMLElement => form().getByRole('spinbutton', { name });
const type = (name: string, value: string): void => void fireEvent.change(number(name), { target: { value } });
const click = (name: string): void => void fireEvent.click(form().getByRole('button', { name }));
const textOf = (result: EditResult | undefined): string => (result === undefined ? 'none' : result.ok ? result.text : result.error.message);

beforeEach(() => setLanguage('en'));

test('a raw text is a number only when it is a whole one, and a range reads in words (#1221)', () => {
  expect(['0', '-3', '07', '', '1.5', '1e3', 'true', '9007199254740992'].map(numberOf)).toEqual([0, -3, 7, undefined, undefined, undefined, undefined, undefined]);
  expect([{}, { min: 0 }, { max: 5 }, { min: 0, max: 5 }].map(acceptedWords)).toEqual(['a whole number', 'a whole number, 0 or more', 'a whole number, 5 or less', 'a whole number from 0 to 5']);
});

test('the global and the workspace value are saved as numbers, 0 included, and the header is not edited (#1221)', async () => {
  const { onApply, onWorkspaceValue, onGlobalValue, onClose } = show('rounds');
  expect(number('app')).toHaveAttribute('placeholder', '2');
  expect([number('app').getAttribute('min'), number('app').getAttribute('max')]).toEqual(['0', '5']);
  type('global value', '3');
  type('app', '0');
  click('save');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(onGlobalValue.mock.calls).toEqual([['rounds', 3]]);
  expect(onWorkspaceValue.mock.calls).toEqual([['app', 'rounds', 0]]);
  expect(onApply).not.toHaveBeenCalled();
});

test('a value outside the range says what is accepted and holds the save until it is mended (#1221)', () => {
  show('rounds');
  for (const [field, value] of [['app', '6'], ['app', '1.5'], ['global value', '-1']] as const) {
    type(field, value);
    expect(form().getByRole('alert')).toHaveTextContent('must be a whole number from 0 to 5');
    expect(form().getByRole('button', { name: 'save' })).toBeDisabled();
    type(field, '');
    expect(form().queryByRole('alert')).toBeNull();
    expect(form().getByRole('button', { name: 'save' })).toBeEnabled();
  }
});

test('a saved value an integer cannot take stays in sight, red, and does not hold a save that leaves it alone (#1221)', async () => {
  const { onWorkspaceValue, onGlobalValue, onClose } = show('rounds', { rounds: true });
  const field = form().getByRole('textbox', { name: 'app' });
  expect(field).toHaveValue('true');
  expect(field).toHaveClass('text-destructive');
  expect(form().queryByRole('alert')).toBeNull();
  type('global value', '1');
  click('save');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(onGlobalValue.mock.calls).toEqual([['rounds', 1]]);
  expect(onWorkspaceValue).not.toHaveBeenCalled();
});

test('a saved text that looks like a number, and a saved null, show red as what they are, and a save mends them (#1221)', async () => {
  const { onWorkspaceValue, onGlobalValue, onClose } = show('rounds', { rounds: '3' }, { rounds: null });
  for (const [name, shown] of [['app', '"3"'], ['global value', 'null']] as const) {
    expect(form().getByRole('textbox', { name })).toHaveValue(shown);
    expect(form().getByRole('textbox', { name })).toHaveClass('text-destructive');
  }
  fireEvent.change(form().getByRole('textbox', { name: 'app' }), { target: { value: '3' } });
  expect(number('app')).toHaveValue(3);
  fireEvent.change(form().getByRole('textbox', { name: 'global value' }), { target: { value: '' } });
  click('save');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(onWorkspaceValue.mock.calls).toEqual([['app', 'rounds', 3]]);
  expect(onGlobalValue.mock.calls).toEqual([['rounds', undefined]]);
});

test('a text variable turned into a number shows its saved texts as texts, keeps a typed one, and turns back (#1221)', () => {
  show('quick', { quick: '3' });
  expect(form().getByRole('textbox', { name: 'app' })).toHaveValue('3');
  fireEvent.change(form().getByRole('textbox', { name: 'global value' }), { target: { value: '4' } });
  click('number');
  expect(form().getByRole('textbox', { name: 'app' })).toHaveValue('"3"');
  expect(form().getByRole('textbox', { name: 'app' })).toHaveClass('text-destructive');
  expect(number('global value')).toHaveValue(4);
  click('text');
  expect(form().getByRole('textbox', { name: 'app' })).toHaveValue('3');
});

test('a click on the type already picked keeps the range (#1221)', () => {
  show('rounds');
  const before = ['minimum', 'maximum'].map((name) => (number(name) as HTMLInputElement).value);
  expect(before).not.toEqual(['', '']);
  click('number');
  expect(['minimum', 'maximum'].map((name) => (number(name) as HTMLInputElement).value)).toEqual(before);
});

test('an override and a new maximum are written into the declaration, which keeps the rest of its range (#1221)', async () => {
  const { onApply, onClose } = show('rounds');
  click(`+ ${ONLY}`);
  type(`app · ${ONLY}`, '1');
  type('maximum', '9');
  click('save');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(textOf(onApply.mock.calls[0]?.[0])).toContain('  rounds: { type: integer, min: 0, max: 9, default: 2, workspaces: { app: 1 } }\n');
});

test('a range that no longer takes the saved default shows the default\'s field, which stays while it is typed in (#1221)', () => {
  show('rounds');
  expect(form().queryByRole('spinbutton', { name: 'default' })).toBeNull();
  type('maximum', '1');
  expect(number('default')).toHaveValue(2);
  expect(form().getByRole('button', { name: 'save' })).toBeDisabled();
  type('default', '1');
  expect(number('default')).toHaveValue(1);
  expect(form().getByRole('button', { name: 'save' })).toBeEnabled();
});

test('a variable turned into a number, and one no longer required, ask for a default before they save (#1221)', async () => {
  const { onApply, onClose } = show('quick');
  click('number');
  click('save');
  expect(await form().findByRole('alert')).toHaveTextContent('a number needs a default, or to be required');
  expect(onApply).not.toHaveBeenCalled();
  type('minimum', '1');
  type('default', '3');
  click('save');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(textOf(onApply.mock.calls[0]?.[0])).toContain('  quick: { type: integer, min: 1, default: 3 }\n');
});

test('switching required off an integer shows the default\'s field (#1221)', () => {
  show('team');
  expect(form().queryByRole('spinbutton', { name: 'default' })).toBeNull();
  fireEvent.click(form().getByRole('switch', { name: 'required' }));
  expect(number('default')).toHaveValue(null);
});

test('a new variable is declared as a number with an open end (#1221)', async () => {
  const { onApply, onClose } = show(undefined);
  fireEvent.change(form().getByRole('textbox', { name: 'name' }), { target: { value: 'tries' } });
  click('number');
  type('minimum', '1');
  type('default', '3');
  click('create');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(textOf(onApply.mock.calls[0]?.[0])).toContain('  tries: { type: integer, min: 1, default: 3 }\n');
});

test('the list shows a 0 as a value, and a refused one red with the range it must be in (#1221)', () => {
  const finding: LintAnnotation = { line: 3, severity: 'red', check: 'value', title: 't', body: 'b', workspaces: ['site'], variable: 'rounds' };
  render(
    <VariableList
      text={TEXT} workspaces={['app', 'site']} onApply={() => undefined} findings={(name) => (name === 'rounds' ? [finding] : [])} onFinding={() => undefined}
      values={{ variables: { app: { rounds: 0 }, site: { rounds: 9 } }, globals: {}, builtIns: {} }}
    />,
  );
  const row = within(screen.getByRole('listitem', { name: 'rounds' }));
  expect(row.getByTitle('rounds · app')).toHaveTextContent('0');
  expect(row.getByTitle('rounds · site')).toHaveClass('text-destructive');
  expect(row.getByRole('button', { name: 'must be a whole number from 0 to 5 · site' })).toBeInTheDocument();
});
