import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ClickupScopePicker } from '@/components/settings/ClickupScopePicker';
import { ClickupScopesProvider } from '@/components/settings/ClickupScopesProvider';
import { Label } from '@/components/ui/label';
import { setLanguage, t } from '@/i18n';
import type { ClickupScopeEntry, ClickupScopePath } from '../../src/types';

beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const SPACES = [{ name: 'Produto', path: { space: '701', folders: [] } }, { name: 'Marketing', path: { space: '702', folders: [] } }];
const TREES: Record<string, ClickupScopeEntry[]> = {
  701: [{ name: 'Sprints', path: { space: '701', folders: ['801'] } }, { name: 'Sprint 12', path: { space: '701', folders: ['801'], list: '901' } }, { name: 'Ideias', path: { space: '701', folders: [], list: '902' } }],
  702: [{ name: 'Campanhas', path: { space: '702', folders: [], list: '903' } }],
};
function stub(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/settings/clickup/spaces')) return json(SPACES);
    return json(TREES[new URL(url, 'http://h').searchParams.get('space') ?? ''] ?? []);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const treeCalls = (fetchMock: ReturnType<typeof vi.fn>, space: string): number =>
  fetchMock.mock.calls.filter(([url]) => String(url) === `/settings/clickup/tree?team=9001&space=${space}`).length;

function Harness({ taken = {}, onPick = vi.fn() }: { taken?: Record<string, string>; onPick?(entry: ClickupScopeEntry): void }) {
  const [value, setValue] = useState<ClickupScopePath>({ space: '', folders: [] });
  return (
    <ClickupScopesProvider>
      <Label htmlFor="scope">{t('settings.source.clickup.scope')}</Label>
      <ClickupScopePicker id="scope" team="9001" value={value} taken={taken} isInvalid={false} onPick={(entry) => { setValue(entry.path); onPick(entry); }} />
    </ClickupScopesProvider>
  );
}
const trigger = () => screen.getByRole('combobox', { name: t('settings.source.clickup.scope') });
const texts = () => screen.getAllByRole('option').map((o) => o.textContent);
const kind = (k: 'space' | 'folder' | 'list') => t(`settings.source.clickup.kind.${k}`);

test('opening reads the Spaces, and expanding a Space by keyboard reads its tree, depth first (#1249)', async () => {
  const user = userEvent.setup();
  const fetchMock = stub();
  render(<Harness />);
  await user.click(trigger());
  await waitFor(() => expect(texts()).toEqual([`Produto${kind('space')}`, `Marketing${kind('space')}`]));
  expect(fetchMock).toHaveBeenCalledWith('/settings/clickup/spaces?team=9001');
  await user.keyboard('{ArrowRight}');
  await waitFor(() => expect(texts()).toEqual([`Produto${kind('space')}`, `Sprints${kind('folder')}`, `Sprint 12${kind('list')}`, `Ideias${kind('list')}`, `Marketing${kind('space')}`]));
  expect(treeCalls(fetchMock, '701')).toBe(1);
  await user.keyboard('{ArrowLeft}');
  await waitFor(() => expect(texts()).toHaveLength(2));
});

test('typing reads every tree not read yet, once, and filters by name (#1249)', async () => {
  const user = userEvent.setup();
  const fetchMock = stub();
  render(<Harness />);
  await user.click(trigger());
  await screen.findByRole('option', { name: /Marketing/ });
  await user.type(screen.getByRole('combobox', { name: t('settings.source.clickup.search') }), 'campa');
  await waitFor(() => expect(texts()).toEqual([`Campanhas${kind('list')}`]));
  expect([treeCalls(fetchMock, '701'), treeCalls(fetchMock, '702')]).toEqual([1, 1]);
});

test('any level is picked; the trigger shows the path and the kind, and the options the other sources\' tags (#1249)', async () => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  stub();
  render(<Harness taken={{ 'list:902': 'ideas' }} onPick={onPick} />);
  await user.click(trigger());
  await user.click(await screen.findByRole('option', { name: /Produto/ }));
  expect(onPick).toHaveBeenLastCalledWith(SPACES[0]);
  await waitFor(() => expect(trigger()).toHaveTextContent(`Produto${kind('space')}`));
  await user.click(trigger());
  await screen.findByRole('option', { name: /Produto/ });
  await user.keyboard('{ArrowRight}');
  expect(await screen.findByRole('option', { name: /Ideias/ })).toHaveTextContent(t('settings.source.clickup.taken', { name: 'ideas' }).trim());
  await user.click(screen.getByRole('option', { name: /Sprints/ }));
  await waitFor(() => expect(trigger()).toHaveTextContent(`Produto / Sprints${kind('folder')}`));
});

test('Enter picks the active option (#1249)', async () => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  stub();
  render(<Harness onPick={onPick} />);
  await user.click(trigger());
  await screen.findByRole('option', { name: /Marketing/ });
  await user.keyboard('{ArrowDown}{Enter}');
  expect(onPick).toHaveBeenLastCalledWith(SPACES[1]);
});
