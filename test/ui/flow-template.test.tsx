import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { TemplateDialog } from '@/components/flow-template/TemplateDialog';
import { reloadRepositories, resetRepositories } from '@/hooks/use-repositories';
import { setLanguage, t } from '@/i18n';
import { type CatalogPick, templateProblems, type TemplateSourceRow } from '@/lib/template-choices';
import { defaultOptions, type TemplateOptions } from '../../src/flow-templates';

const row = (id: string, extra: Partial<TemplateSourceRow> = {}): TemplateSourceRow => ({ id, name: id, type: 'github', columns: ['Ready', 'Doing'], ...extra });
let repositories: object[];
beforeEach(() => {
  setLanguage('pt');
  resetRepositories();
  repositories = [];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(repositories), { status: 200, headers: { 'content-type': 'application/json' } })));
});

interface HarnessProps { rows?: TemplateSourceRow[]; start?: Partial<TemplateOptions>; taken?: string[]; onDismiss?(): void; onOptions?(options: TemplateOptions): void }
// The state both owners keep: the pick, the options and what they judge
function Harness({ rows = [], start = {}, taken = [], onDismiss = () => undefined, onOptions }: HarnessProps) {
  const [pick, setPick] = useState<CatalogPick>('delivery');
  const [options, setOptions] = useState<TemplateOptions>({ ...defaultOptions(), sources: Object.fromEntries(rows.map((r) => [r.id, { columns: { spec: { from: ['Ready'] }, dev: { from: ['Doing'] } } }])), ...start });
  const set = (next: TemplateOptions): void => { setOptions(next); onOptions?.(next); };
  const problems = templateProblems(pick, options, []);
  return (
    <TemplateDialog
      title="título" hasClose hasBlank pick={pick} onPick={setPick} options={options} taken={taken} problems={problems} rows={rows} onDismiss={onDismiss}
      onSwitches={(patch) => set({ ...options, ...patch })} onSource={(id, source) => set({ ...options, sources: { ...options.sources, [id]: source } })}
      footer={<button type="button" disabled={problems.isAfterBad || problems.silent.length > 0}>aplicar</button>}
    />
  );
}
const line = (): (string | null)[] => within(screen.getByRole('list', { name: t('template.stages') })).getAllByRole('listitem').map((li) => li.firstElementChild!.textContent);
const primary = () => screen.getByRole('button', { name: 'aplicar' });
const held = () => screen.getAllByRole('status').at(-1)!;

test('the catalog lists the templates, discovery as soon and not selectable, and picking one changes the line (#368)', async () => {
  const user = userEvent.setup();
  render(<Harness />);
  expect(line()).toEqual(['Spec', 'Plan', 'Dev', 'CI', 'In Review', 'Done']);
  expect(screen.getByRole('button', { name: /^delivery/ })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('button', { name: /^discovery/ })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: /^exploratory/ }));
  expect(line()).toEqual(['Dev', 'In Review', 'Done']);
  expect(screen.getByText(t('template.kind.together'))).toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'CI' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: new RegExp(`^${t('template.blank')}`) }));
  expect(line()).toEqual([t('settings.stages.unnamed')]);
  expect(screen.queryByText(t('template.tune'))).not.toBeInTheDocument();
});

test('each option puts its stage in the line or takes it out, and a name another flow has enters with its number (#368)', async () => {
  const user = userEvent.setup();
  render(<Harness taken={['Dev']} />);
  await user.click(screen.getByRole('switch', { name: 'UI Design' }));
  await user.click(screen.getByRole('switch', { name: 'Evaluate' }));
  await user.click(screen.getByRole('switch', { name: 'CI' }));
  await user.click(screen.getByRole('radio', { name: t('template.done.none') }));
  expect(line()).toEqual(['Spec', 'UI Design', 'Plan', 'Dev 2', 'Evaluate', 'In Review']);
  expect(screen.getByText(/volta · .*direto para Dev 2 · voltam para Dev 2: reprovou, feedback$/)).toBeInTheDocument();
  await user.click(screen.getByRole('switch', { name: t('template.review.reviews') }));
  expect(screen.getByText(/reprovou, revisão pediu mudanças, feedback$/)).toBeInTheDocument();
});

test('a bad delay is said in place and in the footer and holds the button, until it is fixed or Done stops deleting (#368)', async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const after = screen.getByLabelText(t('template.done.after'));
  await user.clear(after);
  expect(primary()).toBeEnabled(); // empty is at once
  await user.type(after, '12');
  expect(after).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent(t('template.error.after'));
  expect([held().textContent, primary().hasAttribute('disabled')]).toEqual([t('template.held.after'), true]);
  await user.click(screen.getByRole('radio', { name: 'só deixar em Done' }));
  expect([held().textContent, primary().hasAttribute('disabled')]).toEqual(['', false]);
});

test('the arrows move the pick inside the Done choices (#368)', async () => {
  const user = userEvent.setup();
  render(<Harness />);
  act(() => screen.getByRole('radio', { name: t('template.done.delete') }).focus());
  await user.keyboard('{ArrowDown>}'); // held: Radix moves the focus a tick after the key, and picks only while it is down
  await waitFor(() => expect(screen.getByRole('radio', { name: 'só deixar em Done' })).toHaveAttribute('aria-checked', 'true'));
  await user.keyboard('{/ArrowDown}');
});

test('a source no stage reads is named at its tab, under its table and in the footer (#368)', async () => {
  const user = userEvent.setup();
  render(<Harness rows={[row('hive'), row('site')]} />);
  await user.click(screen.getByRole('radio', { name: 'site' }));
  for (const stage of ['Spec', 'Dev']) {
    await user.click(screen.getByRole('combobox', { name: t('template.sources.fromLabel', { stage, source: 'site' }) }));
    await user.click(screen.getByRole('option', { name: stage === 'Spec' ? 'Ready' : 'Doing' }));
    await user.keyboard('{Escape}');
  }
  expect(screen.getByRole('alert')).toHaveTextContent(t('template.error.silent', { source: 'site' }));
  expect(screen.getByRole('img', { name: t('template.sources.silent', { source: 'site' }) })).toBeInTheDocument();
  expect(held()).toHaveTextContent('site não alimenta nenhuma etapa: veja as colunas');
  expect(primary()).toBeDisabled();
});

test('Escape with a columns list open closes only the list; the next one, or the ×, dismisses the dialog (#368)', async () => {
  const user = userEvent.setup();
  const onDismiss = vi.fn();
  render(<Harness rows={[row('hive')]} onDismiss={onDismiss} />);
  await user.click(screen.getByRole('combobox', { name: t('template.sources.fromLabel', { stage: 'Plan', source: 'hive' }) }));
  expect(screen.getByRole('option', { name: 'Ready' })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('option')).not.toBeInTheDocument();
  expect(onDismiss).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(onDismiss).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: t('template.close') }));
  expect(onDismiss).toHaveBeenCalledTimes(2);
});

test('a move and an end are picked per source; the end is not there while Done only rests (#368)', async () => {
  const user = userEvent.setup();
  const onOptions = vi.fn();
  render(<Harness rows={[row('hive', { error: 'sem acesso' })]} onOptions={onOptions} />);
  expect(screen.getByRole('alert')).toHaveTextContent('sem acesso');
  await user.click(screen.getByRole('combobox', { name: t('template.sources.moveLabel', { stage: 'Plan', source: 'hive' }) }));
  await user.click(screen.getByRole('option', { name: 'Doing' }));
  const end = { stage: 'Done', source: 'hive' };
  await user.click(screen.getByRole('combobox', { name: t('template.sources.end', end) }));
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([t('template.sources.noEnd'), ...['archive', 'remove', 'close', 'delete'].map((type) => t(`settings.stages.finish.${type}` as 'settings.stages.finish.close'))]);
  await user.click(screen.getByRole('option', { name: t('settings.stages.finish.close') }));
  const last = onOptions.mock.lastCall![0] as TemplateOptions;
  expect(last.sources.hive).toEqual({ columns: { spec: { from: ['Ready'] }, dev: { from: ['Doing'] }, plan: { from: [], move: 'Doing' } }, end: 'close' });
  await user.click(screen.getByRole('radio', { name: 'só deixar em Done' }));
  expect(screen.queryByText(t('template.sources.end', end))).not.toBeInTheDocument();
});

test('with a repository on GitLab, CI on says the Hive does not read it, and off says nothing (#368, #790)', async () => {
  const user = userEvent.setup();
  repositories = [{ host: 'gitlab.com', repository: 'g/p' }];
  await reloadRepositories();
  render(<Harness />);
  const warning = t('template.ci.gitlab', { ci: 'CI' });
  expect(screen.getByText(warning)).toBeInTheDocument();
  expect(primary()).toBeEnabled();
  await user.click(screen.getByRole('switch', { name: 'CI' }));
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
});
