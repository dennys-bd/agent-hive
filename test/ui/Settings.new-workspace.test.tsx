import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage, t } from '@/i18n';
import { openNewWorkspace, resetNewWorkspace, startCreation } from '@/lib/new-workspace';
import { isSettingsHeld } from '@/lib/open-workspace';
import { toast } from '@/lib/toast';
import type { SettingsInfo, State, Task } from '../../src/types';
import { type Answers, type Reply, serve } from './machines-fixtures';
import { MACHINES } from './new-workspace-kit';
import { infoWith, ws } from './settings-info-fixture';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const HIVE = ws('hive', 'local');
const API = ws('api', 'local');
const ANSWERS: Answers = {
  ...MACHINES, 'POST /new-workspace/folder': { body: { path: '/api', machine: 'local' } }, 'POST /new-workspace/workspace': { body: { ok: true } },
  'GET /settings': { body: infoWith([HIVE, API]) }, 'POST /settings': { body: {} },
};
const names = (): string[] => screen.getAllByLabelText(new RegExp(`^${t('settings.workspaces.name')} \\d`)).map((field) => (field as HTMLInputElement).value);
const openSection = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => { await user.click(screen.getByRole('button', { name: t('settings.section.workspaces') })); };
const createApi = (): void => act(() => { openNewWorkspace(); startCreation({ name: 'api', parent: '/', machine: 'local' }); });
const save = (): HTMLElement => screen.getByRole('button', { name: t('settings.save') });
const editFirst = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => { await user.type(screen.getByLabelText(`${t('settings.workspaces.name')} 1`), '2'); };
/** A reply the test sends when it wants to. */
const later = (): { reply: Promise<Reply>; send(reply: Reply): void } => {
  let send: (reply: Reply) => void = () => undefined;
  const reply = new Promise<Reply>((resolve) => { send = resolve; });
  return { reply, send: (answer) => send(answer) };
};

beforeEach(() => { setLanguage('en'); });
afterEach(() => { resetNewWorkspace(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('a workspace created with the page open joins it once, as no change, and the next save keeps it (#1400)', async () => {
  const user = userEvent.setup();
  const { asked, bodies } = serve(ANSWERS);
  render(<Settings info={infoWith([HIVE])} onSaved={vi.fn()} />);
  await openSection(user);
  createApi();
  await waitFor(() => expect(names()).toEqual(['hive', 'api']));
  expect(isSettingsHeld()).toBe(false);
  await editFirst(user);
  expect(isSettingsHeld()).toBe(true);
  await user.click(save());
  await waitFor(() => expect(asked).toContain('POST /settings'));
  const body = bodies[asked.indexOf('POST /settings')] as { workspaces: { name: string }[] };
  expect(body.workspaces.map((w) => w.name)).toEqual(['hive2', 'api']);
});

test('save waits from the write of the workspace until the page has it, on a page opened meanwhile too (#1400)', async () => {
  const user = userEvent.setup();
  const write = later();
  const read = later();
  const { asked } = serve({ ...ANSWERS, 'POST /new-workspace/workspace': write.reply, 'GET /settings': read.reply });
  createApi();
  await waitFor(() => expect(asked).toContain('POST /new-workspace/workspace'));
  render(<Settings info={infoWith([HIVE])} onSaved={vi.fn()} />);
  await openSection(user);
  await editFirst(user);
  expect(save()).toBeDisabled();
  await act(async () => { write.send({ body: { ok: true } }); });
  await waitFor(() => expect(asked).toContain('GET /settings'));
  expect(save()).toBeDisabled();
  await act(async () => { read.send({ body: infoWith([HIVE, API]) }); });
  await waitFor(() => expect(save()).toBeEnabled());
  expect(names()).toEqual(['hive2', 'api']);
});

test('a failed read of the new workspace keeps save held, since a save would remove it, until trying again reads it (#1400)', async () => {
  const user = userEvent.setup();
  const answers: Answers = { ...ANSWERS, 'GET /settings': { status: 500, body: { error: 'boom' } } };
  serve(answers);
  render(<Settings info={infoWith([HIVE])} onSaved={vi.fn()} />);
  await openSection(user);
  await editFirst(user);
  createApi();
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('boom', expect.anything()));
  expect(save()).toBeDisabled();
  answers['GET /settings'] = ANSWERS['GET /settings'] as Answers[string];
  const retry = vi.mocked(toast.error).mock.calls[0]?.[1] as unknown as { action: { onClick(): void } } | undefined;
  act(() => { retry?.action.onClick(); });
  await waitFor(() => expect(save()).toBeEnabled());
  expect(names()).toEqual(['hive2', 'api']);
});

test('a save confirmed while the workspace is being written is not sent (#1400)', async () => {
  const user = userEvent.setup();
  const { asked } = serve({ ...ANSWERS, 'POST /new-workspace/workspace': later().reply });
  const base = infoWith([HIVE]);
  const flows = [{ name: 'main', stages: [{ name: 'queue', from: {} }, { name: 'dev', from: {} }], transitions: [] }];
  const info: SettingsInfo = { ...base, config: { ...base.config!, comb: { ...base.config!.comb, flows } } };
  const task: Task = { item: { itemId: 'board:I1', id: '1', title: 'T', body: '', url: '', source: 'board' }, stage: 'queue', boardColumn: 'Ready', auto: true };
  render(<Settings info={info} state={{ tasks: [task], activities: [] } as unknown as State} onSaved={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: t('settings.section.flow') }));
  await user.click(screen.getByRole('button', { name: t('settings.stages.remove') }));
  await user.click(save());
  const dialog = await screen.findByRole('alertdialog');
  createApi();
  await waitFor(() => expect(asked).toContain('POST /new-workspace/workspace'));
  await user.click(within(dialog).getByRole('button', { name: t('settings.stages.deleteMoves.confirm') }));
  expect(asked).not.toContain('POST /settings');
});

test('a page that already has it adds nothing (#1400)', async () => {
  const user = userEvent.setup();
  const { asked } = serve(ANSWERS);
  render(<Settings info={infoWith([HIVE, API])} onSaved={vi.fn()} />);
  await openSection(user);
  await editFirst(user);
  createApi();
  await waitFor(() => expect(asked).toContain('GET /settings'));
  await waitFor(() => expect(save()).toBeEnabled());
  expect(names()).toEqual(['hive2', 'api']);
});

test('a folder to add as it is becomes an unsaved row, on opening and on a page already open (#1400)', async () => {
  serve(ANSWERS);
  const info = infoWith([HIVE]);
  const view = (name: string) => ({ section: 'workspaces' as const, folder: { path: `/${name}`, machine: 'local' as const, name } });
  const first = view('full');
  const { rerender } = render(<Settings info={info} view={first} onSaved={vi.fn()} />);
  expect(names()).toEqual(['hive', 'full']);
  expect(isSettingsHeld()).toBe(true);
  rerender(<Settings info={info} view={view('other')} onSaved={vi.fn()} />);
  await waitFor(() => expect(names()).toEqual(['hive', 'full', 'other']));
});

test('the section offers add folder, then new empty workspace; the first setup only the folder (#1400)', async () => {
  const user = userEvent.setup();
  serve(ANSWERS);
  const { unmount } = render(<Settings info={infoWith([HIVE])} onSaved={vi.fn()} />);
  await openSection(user);
  const buttons = screen.getAllByRole('button').map((button) => button.textContent);
  expect(buttons.indexOf(t('workspace.newEmpty'))).toBe(buttons.indexOf(t('settings.workspaces.addFolder')) + 1);
  unmount();
  render(<Settings info={{ ...infoWith([HIVE]), configured: false }} onSaved={vi.fn()} />);
  await openSection(user);
  expect(screen.queryByRole('button', { name: t('workspace.newEmpty') })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.workspaces.addFolder') })).toBeInTheDocument();
});
