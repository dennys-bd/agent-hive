import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { LintAnnotation } from '../../src/template-lint';
import { VariableList } from '@/components/plugins/VariableList';
import { setLanguage } from '@/i18n';
import { LINT_INPUT, VARS_TEXT, WORKSPACES } from './plugins-fixtures';

// #1262: the column's cards, from a text, the values and the lint's findings
const show = (props: Partial<Parameters<typeof VariableList>[0]> = {}) =>
  render(<VariableList text={VARS_TEXT} values={LINT_INPUT} workspaces={WORKSPACES} findings={() => []} onFinding={vi.fn()} {...props} />);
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
  for (const role of ['textbox', 'combobox', 'switch', 'button']) expect(screen.queryAllByRole(role)).toEqual([]);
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
  expect(within(row('testCommand')).getByRole('button')).toHaveTextContent('missing · no value in any workspace');
  expect(within(row('delivery')).getByRole('button')).toHaveTextContent('not one of stacked, single · agent-hive');
  expect(row('delivery')).toHaveClass('border-destructive/30');
  expect(row('reviewDepth')).not.toHaveClass('border-destructive/30');
  fireEvent.click(within(row('e2eCommand')).getByRole('button'));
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
