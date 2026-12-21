import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { searchEntries } from '@/components/settings/McpSection';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { searchSettings } from '@/lib/settings-search';
import type { SettingsInfo } from '../../src/types';
import { MCP_READ } from './mcp-fixtures';
import { json } from './plugins-fixtures';
import { PROTOCOL_READ, passageOf, withPassages } from './protocol-fixtures';

// #1262: Settings' mcp and protocol section, over the page that holds it
const INFO: SettingsInfo = { configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }] };
const protocolReads = { count: 0 };

beforeEach(() => {
  setLanguage('pt');
  protocolReads.count = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') return json({ ok: true });
    if (path === '/api/mcp') return json(MCP_READ);
    if (path !== '/api/protocol') return json({});
    protocolReads.count += 1;
    return json(withPassages(passageOf('p1', 'ask', 'mine')));
  }));
});
afterEach(() => vi.unstubAllGlobals());

const go = (name: string) => userEvent.click(within(screen.getByRole('navigation', { name: t('settings.nav') })).getByRole('button', { name }));

test('the section shows the tools, the servers and the protocol, in this order, and no save bar; it is not offered before the Hive is configured (#1262)', async () => {
  const { unmount } = render(<Settings info={INFO} view={{ section: 'mcp' }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('mcp e protocolo');
  await screen.findByText('playwright');
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['copiar briefs e handoffs para a source', 'ferramentas do Hive', 'servidores externos', 'protocolo']);
  // a passage's own save shares the word, so only a save outside the cards counts
  expect(screen.queryAllByRole('button', { name: t('settings.save') }).filter((b) => b.closest('article') === null)).toEqual([]);
  unmount();
  render(<Settings info={{ ...INFO, configured: false }} onSaved={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'mcp e protocolo' })).not.toBeInTheDocument();
});

test('a tool switched reads the protocol again, since its blocks follow the tools (#1262)', async () => {
  render(<Settings info={INFO} view={{ section: 'mcp' }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await screen.findByRole('article', { name: 'p1' });
  const before = protocolReads.count;
  await userEvent.click(await screen.findByRole('switch', { name: 'hive_recall' }));
  await waitFor(() => expect(protocolReads.count).toBe(before + 1));
});

test('a passage being written survives another section, and leaving Settings with it asks first (#1262)', async () => {
  const onCancel = vi.fn();
  render(<Settings info={INFO} view={{ section: 'mcp' }} onSaved={vi.fn()} onCancel={onCancel} />);
  const box = () => within(screen.getByRole('article', { name: 'p1' })).getByRole('textbox', { name: 'texto do trecho' });
  await screen.findByRole('article', { name: 'p1' });
  await userEvent.type(box(), ' too');
  await go('app');
  await go('mcp e protocolo');
  expect(box()).toHaveValue('mine too');
  await userEvent.click(screen.getByRole('button', { name: t('settings.back') }));
  expect(onCancel).not.toHaveBeenCalled();
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: t('settings.discard.confirm') }));
  expect(onCancel).toHaveBeenCalledOnce();
});

test('the search finds the tools, the servers, the protocol and its passages (#1262)', () => {
  expect(PROTOCOL_READ.blocks.length).toBeGreaterThan(0);
  for (const query of ['copiar briefs', 'ferramentas do Hive', 'servidores externos', 'protocolo', 'seus trechos']) {
    expect(searchSettings(query, searchEntries(), 'pt')[0].entry.view).toEqual({ section: 'mcp' });
  }
});
