import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { LintAnnotation } from '../../src/template-lint';
import { VariableList } from '@/components/plugins/VariableList';
import { setLanguage } from '@/i18n';
import { BUILD_TEXT, LINT_INPUT, VARS_TEXT, WORKSPACES } from './plugins-fixtures';

// #1262: the column's cards, from a text, the values and the lint's findings
const show = (props: Partial<Parameters<typeof VariableList>[0]> = {}) =>
  render(<VariableList text={VARS_TEXT} values={LINT_INPUT} workspaces={WORKSPACES} findings={() => []} onFinding={vi.fn()} isOff={false} onList={vi.fn()} onUnlist={vi.fn()} onOpen={vi.fn()} {...props} />);
const row = (name: string): HTMLElement => within(screen.getByRole('list', { name: 'variables' })).getByRole('listitem', { name });
const finding = (check: LintAnnotation['check'], line: number, workspaces?: string[]): LintAnnotation =>
  ({ line, severity: check === 'unused' ? 'yellow' : 'red', check, title: check, body: '', ...(workspaces === undefined ? {} : { workspaces }) });

beforeEach(() => setLanguage('en'));

test('a card per name the header lists, in its order, with whose it is and each workspace\'s value and source (#1262)', () => {
  show();
  expect(screen.getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['delivery', 'e2eCommand', 'reviewDepth', 'testCommand']);
  expect(row('delivery')).toHaveTextContent("deliverythe Hive'ssinglethe Hive's valuestackedworkspace value");
  expect(row('e2eCommand')).toHaveTextContent('e2eCommandyours—pnpm e2eworkspace value');
  expect(row('reviewDepth')).toHaveTextContent('fullglobal valuefullglobal value');
  expect(row('testCommand')).toHaveTextContent("testCommandthe Hive'sno valueno value");
  for (const role of ['textbox', 'combobox', 'switch']) expect(screen.queryAllByRole(role)).toEqual([]);
});

test('under "view as" the other workspaces\' lines are dimmed (#1262)', () => {
  show({ viewAs: 'hive-site' });
  expect(within(row('delivery')).getByTitle('delivery · agent-hive').parentElement).toHaveClass('opacity-40');
  expect(within(row('delivery')).getByTitle('delivery · hive-site').parentElement).not.toHaveClass('opacity-40');
});

test('a finding reads in words and opens its line, named after where it is: the header or the text (#1262)', () => {
  const onFinding = vi.fn();
  const found: Record<string, LintAnnotation> = { reviewDepth: finding('unused', 6), e2eCommand: finding('required', 11, ['agent-hive']), testCommand: finding('required', 11, [...WORKSPACES]), delivery: finding('value', 12, ['agent-hive']) };
  const values = { ...LINT_INPUT, variables: { ...LINT_INPUT.variables, 'agent-hive': { delivery: 'both' } } };
  show({ values, findings: (name) => [found[name]], onFinding });
  expect(within(row('reviewDepth')).getByRole('button', { name: 'in the header and never used' })).toHaveAttribute('title', 'see it in the header');
  expect(within(row('e2eCommand')).getByRole('button', { name: 'missing · no value in agent-hive' })).toHaveAttribute('title', 'see it in the text');
  expect(within(row('testCommand')).getByRole('button', { name: /^missing/ })).toHaveTextContent('missing · no value in any workspace');
  expect(within(row('delivery')).getByRole('button', { name: /^not one of/ })).toHaveTextContent('not one of stacked, single · agent-hive');
  expect(row('delivery')).toHaveClass('border-destructive/30');
  expect(row('reviewDepth')).not.toHaveClass('border-destructive/30');
  fireEvent.click(within(row('e2eCommand')).getByRole('button', { name: /^missing/ }));
  expect(onFinding).toHaveBeenCalledWith(found.e2eCommand);
});

test('a name Settings does not define has no owner and no value, and its finding says so (#1262)', () => {
  show({ values: { ...LINT_INPUT, definitions: [] }, findings: (name) => (name === 'delivery' ? [finding('undeclared', 12)] : []) });
  expect(row('delivery')).toHaveTextContent(/^deliverydoes not exist in Settings$/);
});

test('a header with no variable, and one that does not parse, each read as one line (#1262)', () => {
  const { unmount } = show({ text: '---\nname: x\n---\n{{ delivery }}\n' });
  expect(screen.getByText('no variable in the header.')).toBeInTheDocument();
  expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  unmount();
  show({ text: '---\nname: x\nvariables: 3\n---\n' });
  expect(screen.getByText('the header has an error: see line 3')).toBeInTheDocument();
});

test('"+ variable" offers what the header does not list, and the card picked takes the focus (#1262)', async () => {
  const user = userEvent.setup();
  const onList = vi.fn();
  const props = { values: LINT_INPUT, workspaces: WORKSPACES, findings: () => [], onFinding: vi.fn(), isOff: false, onUnlist: vi.fn(), onOpen: vi.fn() };
  function Column() {
    const [text, setText] = useState(BUILD_TEXT);
    return <VariableList {...props} text={text} onList={(name) => { onList(name); setText(text.replace('  - delivery\n', `  - delivery\n  - ${name}\n`)); }} />;
  }
  render(<Column />);
  await user.click(screen.getByRole('button', { name: '+ variable' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['testCommand', 'e2eCommand', 'reviewDepth', 'create in Settings']);
  await user.click(screen.getByRole('menuitem', { name: 'e2eCommand' }));
  expect(onList).toHaveBeenCalledWith('e2eCommand');
  await waitFor(() => expect(screen.getByRole('button', { name: 'edit e2eCommand in Settings' })).toHaveFocus());
});

test('\u00d7 takes a name out and the next card takes the focus, "+ variable" after the last (#1262)', async () => {
  const user = userEvent.setup();
  const onUnlist = vi.fn();
  show({ onUnlist });
  await user.click(screen.getByRole('button', { name: 'take delivery out of the header' }));
  expect(onUnlist).toHaveBeenCalledWith('delivery');
  expect(screen.getByRole('button', { name: 'edit e2eCommand in Settings' })).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'take testCommand out of the header' }));
  expect(screen.getByRole('button', { name: '+ variable' })).toHaveFocus();
});

test('a card opens its variable, one nobody defined is created by its name; with the text read only both edits are off and the way stays (#1262)', async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  show({ onOpen, isOff: true, values: { ...LINT_INPUT, definitions: LINT_INPUT.definitions.filter((v) => v.name !== 'delivery') } });
  expect(screen.getByRole('button', { name: '+ variable' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'take e2eCommand out of the header' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'create delivery in Settings' }));
  await user.click(screen.getByRole('button', { name: 'edit e2eCommand in Settings' }));
  expect(onOpen.mock.calls).toEqual([['delivery'], ['e2eCommand']]);
});
