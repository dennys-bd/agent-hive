import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CreateTaskDialog } from '@/components/CreateTaskDialog';
import { type CreateDraft, withOptions } from '@/hooks/use-create-draft';
import { setLanguage } from '@/i18n';
import { type CreateTargets, CreateTargetsContext } from '@/lib/create-targets';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }) }));

// #1259: one ClickUp source; its List's statuses and its Space's tags, as GET /sources/sprint/create-options answers them
const TARGETS: CreateTargets = { hiveSource: true, createIn: 'hive', sources: [{ name: 'sprint', type: 'clickup' }] };
const OPTIONS = { statuses: ['to do', 'in progress'], labels: ['api'] };
const DRAFT: CreateDraft = { title: 'Fix', body: '', destination: 'github', workspace: undefined, stage: undefined, source: 'sprint', status: undefined, labels: [], issueType: undefined };
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
// create-options answer at once (getJson passes no init); every POST waits for ever
const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
  (init === undefined && String(input) === '/sources/sprint/create-options' ? Promise.resolve(json(OPTIONS)) : new Promise<Response>(() => undefined)));
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)) as unknown);
const box = (name: string | RegExp) => screen.getByRole('combobox', { name });

beforeEach(() => { setLanguage('pt'); fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

test('withOptions never puts a source that cannot leave the Project off it, even with no status (#1259)', () => {
  expect(withOptions(DRAFT, 'sprint', { statuses: ['to do'], labels: [] }, undefined, false).status).toBe('to do');
  expect(withOptions(DRAFT, 'sprint', { statuses: [], labels: [] }, undefined, false).status).toBeUndefined();
  expect(withOptions(DRAFT, 'sprint', { statuses: [], labels: [] }).status).toBeNull();
});

test('a clickup source shows its List\'s statuses with no fora do project and no type menu; criar issue posts the status (#1259)', async () => {
  const user = userEvent.setup();
  render(
    <CreateTargetsContext.Provider value={TARGETS}>
      <CreateTaskDialog state={{ workspaces: ['hive'], flows: [], sourceWorkspaces: {} }} title="Fix" onClose={vi.fn()} onOpenTask={vi.fn()} source="sprint" />
    </CreateTargetsContext.Provider>,
  );
  await waitFor(() => expect(box(/status/)).toHaveTextContent('to do'));
  expect(screen.queryByRole('combobox', { name: 'tipo de issue' })).not.toBeInTheDocument();
  expect(screen.queryByText('no project')).not.toBeInTheDocument();
  await user.click(box(/status/));
  expect(screen.queryByRole('option', { name: 'fora do project' })).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'criar issue' }));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]).toEqual({ title: 'Fix', body: '', source: 'sprint', labels: [], status: 'to do' });
});
