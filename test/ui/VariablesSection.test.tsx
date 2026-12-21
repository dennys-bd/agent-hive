import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { searchEntries } from '@/components/settings/VariablesSection';
import { setLanguage, t } from '@/i18n';
import { searchSettings } from '@/lib/settings-search';
import { json } from './plugins-fixtures';
import { CONFIGURED, stubVariables, VARIABLES_READ } from './variables-fixtures';

// #1262: Settings' variables section, over the page that holds it
const open = () => render(<Settings info={CONFIGURED} view={{ section: 'variables' }} onSaved={vi.fn()} onCancel={vi.fn()} />);
const row = async (name: string) => within(await screen.findByRole('list', { name: 'variables' })).getByRole('listitem', { name });

beforeEach(() => {
  setLanguage('en');
  stubVariables({ read: VARIABLES_READ, calls: [] });
});
afterEach(() => vi.unstubAllGlobals());

test('each row says whose the variable is, its value per workspace with where it comes from, and who reads it (#1262)', async () => {
  open();
  const flags = await row('featureFlags');
  expect(flags).toHaveTextContent("the Hive's");
  expect(flags).toHaveTextContent('agent-hivealwaysworkspace value');
  expect(flags).toHaveTextContent("hive-sitenonethe Hive's value");
  expect(flags).toHaveTextContent('plan, spec');
  const host = await row('previewHost');
  expect(host).toHaveTextContent('yours');
  expect(host).toHaveTextContent('agent-hivepreview.example.comglobal value');
  expect(host).toHaveTextContent('no template uses it');
  expect(await row('e2eCommand')).toHaveTextContent('a protocol passage');
  expect(screen.queryByRole('button', { name: t('settings.save') })).not.toBeInTheDocument();
});

test('a missing required value and one out of its range read as findings on their workspace (#1262)', async () => {
  open();
  expect(await row('e2eCommand')).toHaveTextContent('hive-site—missing · no value');
  expect(await row('fixTries')).toHaveTextContent('hive-site0below 1');
});

test('the built-ins are read only, each leading to the section it comes from (#1262)', async () => {
  open();
  const card = await screen.findByRole('region', { name: 'built-in' });
  await screen.findByText('main'); // the read landed
  expect(within(card).getByRole('listitem', { name: 'fork' })).toHaveTextContent('agent-hivenot a fork');
  expect(within(card).getByRole('listitem', { name: 'nestedRepos' })).toHaveTextContent('agent-hivedocshive-sitenone');
  expect(within(card).getByRole('listitem', { name: 'gitlabHosts' })).toHaveTextContent('all');
  await userEvent.click(within(card).getByRole('button', { name: 'baseBranch: in execution' }));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('settings.section.execution'));
});

test('a read that failed says so and is read again on request (#1262)', async () => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => (path.startsWith('/api/variables') ? json({ error: 'x' }, 500) : json([]))));
  open();
  // the page's own source read refuses in this stub and has its alert too: this one is found by its words
  const alert = (await screen.findByText(/the variables could not be read\./)).closest<HTMLElement>('[role="alert"]');
  expect(alert).not.toBeNull();
  stubVariables({ read: VARIABLES_READ, calls: [] });
  await userEvent.click(within(alert as HTMLElement).getByRole('button', { name: t('task.retry') }));
  expect(await row('featureFlags')).toBeInTheDocument();
});

test('the search finds the section, the built-ins and a variable by its name (#1262)', () => {
  for (const query of ['variables', 'built-in', 'fixTries']) expect(searchSettings(query, searchEntries(['fixTries']), 'en')[0].entry.view).toEqual({ section: 'variables' });
});
