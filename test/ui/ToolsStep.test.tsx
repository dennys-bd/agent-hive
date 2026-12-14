import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ToolsStep } from '@/components/tour/ToolsStep';
import { INSTALL, installOs } from '@/components/tour/install-guide';
import { setLanguage, t } from '@/i18n';
import { jsonResponse } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ agents: [], tools: [] }));

beforeEach(() => {
  setLanguage('en');
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const rowOf = (name: string): HTMLElement | null => within(screen.getByRole('list', { name: t('tour.tools.title') })).getByText(name).closest('li');

test('the agents, then the tools: found with the version, not found, and the first missing one\'s install line for this OS (#657)', () => {
  render(
    <ToolsStep
      agents={[{ agent: 'claude', available: true, version: '2.1.0 (Claude Code)' }, { agent: 'codex', available: false }]}
      tools={[{ tool: 'git', available: true }, { tool: 'gh', available: false }]} onChecked={vi.fn(async () => undefined)}
    />,
  );
  expect(within(screen.getByRole('list', { name: t('tour.tools.title') })).getAllByRole('listitem').map((li) => li.firstChild?.textContent)).toEqual(['claude', 'codex', 'git', 'gh']);
  expect(rowOf('claude')).toHaveTextContent(t('tour.tools.version', { version: '2.1.0 (Claude Code)' }));
  expect(rowOf('codex')).toHaveTextContent(t('tour.tools.missing'));
  expect(rowOf('git')).toHaveTextContent(t('tour.tools.found'));
  expect(screen.getByText(t('tour.tools.install', { name: 'codex' }))).toBeInTheDocument();
  expect(screen.getByText(INSTALL.codex.commands[installOs()])).toBeInTheDocument();
  for (const note of ['tour.tools.agents', 'tour.tools.git', 'tour.tools.prs'] as const) expect(screen.getByText(t(note))).toBeInTheDocument();
});

test('with everything found there is no install line (#657)', () => {
  render(<ToolsStep agents={[{ agent: 'claude', available: true }]} tools={[{ tool: 'git', available: true }]} onChecked={vi.fn(async () => undefined)} />);
  expect(screen.queryByText(t('tour.tools.page'))).toBeNull();
});

test('check again posts /tools/check, then reloads through onChecked (#657)', async () => {
  const user = userEvent.setup();
  const onChecked = vi.fn(async () => undefined);
  render(<ToolsStep agents={[]} tools={[]} onChecked={onChecked} />);
  await user.click(screen.getByRole('button', { name: t('tour.tools.check') }));
  await waitFor(() => expect(onChecked).toHaveBeenCalledTimes(1));
  const [[url, init]] = fetchMock.mock.calls;
  expect([String(url).endsWith('/tools/check'), init?.method]).toEqual([true, 'POST']);
});
