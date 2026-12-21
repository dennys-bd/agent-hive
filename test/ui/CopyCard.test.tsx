import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CopyCard } from '@/components/settings/CopyCard';
import { setLanguage } from '@/i18n';
import { json } from './plugins-fixtures';

// #1262: one switch per workspace, read from the saved config, since a reload of the page's own info would drop the user's edits
const NOTE = 'desligar para as cópias; os comentários já feitos ficam na source';
const label = (workspace: string): string => `copiar briefs e handoffs para a source ${workspace}`;
let refuse = false;
const calls: unknown[] = [];

beforeEach(() => {
  setLanguage('pt');
  refuse = false;
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/settings') return json({ config: { comb: { workspaces: [{ name: 'agent-hive', copyDocuments: false }, { name: 'core-api', copyDocuments: true }] } } });
    calls.push([init?.method, path, JSON.parse(String(init?.body))]);
    return refuse ? json({ error: 'hive.config.json could not be written; see hive.log' }, 500) : json({ on: true });
  }));
});
afterEach(() => vi.unstubAllGlobals());

test('the card says who can read the copies; each workspace has its switch, and the note shows while it is on (#1262)', async () => {
  render(<CopyCard />);
  expect(await screen.findByRole('switch', { name: label('core-api') })).toBeChecked();
  expect(screen.getByText(/quem pode ler o item pode ler os comentários/)).toBeInTheDocument();
  expect(screen.getAllByText(NOTE)).toHaveLength(1);
  await userEvent.click(screen.getByRole('switch', { name: label('agent-hive') }));
  expect(calls).toEqual([['PUT', '/workspaces/agent-hive/copy-documents', { on: true }]]);
  expect(screen.getAllByText(NOTE)).toHaveLength(2);
});

test('a refused switch goes back (#1262)', async () => {
  refuse = true;
  render(<CopyCard />);
  await userEvent.click(await screen.findByRole('switch', { name: label('agent-hive') }));
  await waitFor(() => expect(screen.getByRole('switch', { name: label('agent-hive') })).not.toBeChecked());
});
