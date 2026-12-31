import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NewWorkspaceHost } from '@/components/new-workspace/NewWorkspaceHost';
import { setLanguage, t } from '@/i18n';
import { hideNewWorkspace, openNewWorkspace, resetNewWorkspace, startCreation } from '@/lib/new-workspace';
import { toast } from '@/lib/toast';
import type { NewRemote } from '../../src/new-workspace-types';
import { type Answers, serve } from './machines-fixtures';
import { MACHINES } from './new-workspace-kit';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const ACCOUNT = { host: 'github.com', login: 'ana', from: 'hive' as const };
const REMOTE: NewRemote = { account: ACCOUNT, owner: 'ana', repository: 'api', isPrivate: true };
const FORM = { name: 'api', parent: '/work', machine: 'local' as const };
const URL_OF = 'https://github.com/ana/api';
const OK: Answers = {
  ...MACHINES, 'GET /new-workspace/accounts?machine=local': { body: { accounts: [ACCOUNT], missing: [], unread: [] } },
  'POST /new-workspace/folder': { body: { path: '/work/api', machine: 'local' } }, 'POST /new-workspace/workspace': { body: { ok: true } },
  'POST /new-workspace/remote': { body: { url: URL_OF } }, 'POST /new-workspace/push': { body: { url: URL_OF } },
};
const refused = (failure: object) => ({ status: 409, body: { error: 'no', failure } });
const onSaved = vi.fn();
const onOpen = vi.fn((_name: string, _isForced?: boolean) => true);
const mount = () => render(<NewWorkspaceHost workspaces={[]} onSaved={onSaved} onOpen={onOpen} onAddFolder={vi.fn()} onOpenAccounts={vi.fn()} />);
const start = (remote?: NewRemote): void => act(() => { openNewWorkspace(); startCreation({ ...FORM, ...(remote === undefined ? {} : { remote }) }); });
const steps = (): string[] => within(screen.getByRole('list', { name: t('newWorkspace.steps') })).getAllByRole('listitem').map((li) => li.dataset.state ?? '');
type ToastAction = { label: string; onClick(): void };
type ToastData = { description?: string; action?: ToastAction; cancel?: ToastAction };

beforeEach(() => { setLanguage('en'); vi.clearAllMocks(); onOpen.mockImplementation(() => true); });
afterEach(() => { resetNewWorkspace(); vi.unstubAllGlobals(); });

test('with the dialog open the end opens the workspace, and the toast leads to the remote (#1400)', async () => {
  serve(OK);
  mount();
  start(REMOTE);
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('api'));
  expect(onSaved).toHaveBeenCalledTimes(1);
  const [title, data] = vi.mocked(toast.success).mock.calls[0] as [string, ToastData];
  expect([title, data.action?.label]).toEqual([t('newWorkspace.toast.created', { name: 'api' }), t('newWorkspace.toast.openHost', { host: 'GitHub' })]);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('closed while it creates, it goes on and the toast opens the workspace (#1400)', async () => {
  const user = userEvent.setup();
  let settle = (_reply: { body: unknown }): void => undefined;
  serve({ ...OK, 'POST /new-workspace/workspace': new Promise((resolve) => { settle = resolve; }) });
  mount();
  start();
  await waitFor(() => expect(steps()).toEqual(['done', 'running']));
  expect(screen.getByText(t('newWorkspace.background'))).toBeInTheDocument();
  await user.click(screen.getAllByRole('button', { name: t('newWorkspace.close') })[0] as HTMLElement);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  await act(async () => { settle({ body: { ok: true } }); });
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  expect(onOpen).not.toHaveBeenCalled();
  (vi.mocked(toast.success).mock.calls[0]?.[1] as ToastData | undefined)?.action?.onClick();
  expect(onOpen).toHaveBeenCalledWith('api');
});

test('the end\'s toast says where the workspace is, and after closing leads to both pages (#1400)', async () => {
  serve(OK);
  mount();
  start(REMOTE);
  act(() => { hideNewWorkspace(); });
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  const data = vi.mocked(toast.success).mock.calls[0]?.[1] as ToastData | undefined;
  expect(data?.description).toBe('/work/api · main · github.com/ana/api');
  expect([data?.action?.label, data?.cancel?.label]).toEqual([t('newWorkspace.toast.open'), t('newWorkspace.toast.openHost', { host: 'GitHub' })]);
});

test('Settings with something unsaved stays, and the toast\'s open asks before it drops the edits (#1400)', async () => {
  const user = userEvent.setup();
  serve(OK);
  onOpen.mockImplementation((_name, isForced) => isForced === true);
  mount();
  start();
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  expect((vi.mocked(toast.success).mock.calls[0]?.[1] as ToastData | undefined)?.action?.label).toBe(t('newWorkspace.toast.open'));
  act(() => { (vi.mocked(toast.success).mock.calls[0]?.[1] as ToastData | undefined)?.action?.onClick(); });
  expect(screen.getByRole('alertdialog')).toHaveTextContent(t('settings.discard.message'));
  expect(onOpen).not.toHaveBeenCalledWith('api', true);
  await user.click(screen.getByRole('button', { name: new RegExp(`^${t('settings.discard.confirm')}`) }));
  expect(onOpen).toHaveBeenCalledWith('api', true);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
});

test('a retry reads the accounts of the machine step 1 used, not of the one the form guessed (#1400)', async () => {
  const { asked } = serve({
    ...OK, 'POST /new-workspace/folder': { body: { path: '/home/u/api', machine: 'wsl:Ubuntu' } }, 'POST /new-workspace/remote': refused({ code: 'taken' }),
    'GET /new-workspace/accounts?machine=wsl%3AUbuntu': { body: { accounts: [ACCOUNT], missing: [], unread: [] } },
  });
  mount();
  start(REMOTE);
  await waitFor(() => expect(asked).toContain('GET /new-workspace/accounts?machine=wsl%3AUbuntu'));
  expect(asked).not.toContain('GET /new-workspace/accounts?machine=local');
});

test('a refused remote keeps its fields to edit, and trying again finishes it (#1400)', async () => {
  const user = userEvent.setup();
  const answers: Answers = { ...OK, 'POST /new-workspace/remote': refused({ code: 'taken' }) };
  const { bodies } = serve(answers);
  mount();
  start(REMOTE);
  expect(await screen.findByText(/ana\/api already exists on GitHub\. The folder and the workspace stay/)).toHaveAttribute('role', 'alert');
  expect(steps()).toEqual(['done', 'done', 'failed', 'todo']);
  const field = screen.getByLabelText(t('newWorkspace.repo'));
  await waitFor(() => expect(field).toBeEnabled());
  await user.type(field, '2');
  answers['POST /new-workspace/remote'] = OK['POST /new-workspace/remote'] as Answers[string];
  await user.click(screen.getByRole('button', { name: new RegExp(`^${t('newWorkspace.retry')}`) }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('api'));
  expect(bodies.at(-1)).toEqual({ workspace: 'api', remote: { ...REMOTE, repository: 'api2' } });
});

test('leaving a failed push opens the workspace as it is; a failed save only closes (#1400)', async () => {
  const user = userEvent.setup();
  const answers: Answers = { ...OK, 'POST /new-workspace/push': refused({ code: 'silent' }) };
  serve(answers);
  mount();
  start(REMOTE);
  await user.click((await screen.findAllByRole('button', { name: t('newWorkspace.openWithoutPush') }))[0] as HTMLElement);
  expect(onOpen).toHaveBeenCalledWith('api');
  onOpen.mockClear();
  answers['POST /new-workspace/workspace'] = { status: 400, body: { error: 'the source is down' } };
  start();
  expect(await screen.findByText(t('newWorkspace.saveFailed', { error: 'the source is down' }))).toBeInTheDocument();
  expect(screen.getByText(t('newWorkspace.saveFailed.closeNote'))).toBeInTheDocument();
  await user.click(screen.getAllByRole('button', { name: t('newWorkspace.close') })[0] as HTMLElement);
  expect(onOpen).not.toHaveBeenCalled();
});

test('a failure after closing is a toast that says what is left (#1400)', async () => {
  const answers: Answers = { ...OK, 'POST /new-workspace/remote': refused({ code: 'permission' }) };
  serve(answers);
  mount();
  const hidden = async (remote?: NewRemote): Promise<[string, ToastData]> => {
    vi.mocked(toast.error).mockClear();
    start(remote);
    act(() => { hideNewWorkspace(); });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    return vi.mocked(toast.error).mock.calls[0] as [string, ToastData];
  };
  const [noRemote, remoteData] = await hidden(REMOTE);
  expect([noRemote, remoteData.action?.label]).toEqual([t('newWorkspace.toast.noRemote', { name: 'api' }), t('newWorkspace.toast.open')]);
  expect(remoteData.description).toMatch(/^GitHub does not let ana create repositories in ana\. The folder/);
  answers['POST /new-workspace/remote'] = OK['POST /new-workspace/remote'] as Answers[string];
  answers['POST /new-workspace/push'] = refused({ code: 'silent' });
  const [noPush, pushData] = await hidden(REMOTE);
  expect([noPush, pushData.description]).toEqual([t('newWorkspace.toast.noPush', { name: 'api' }), t('newWorkspace.toast.noPush.text', { host: 'GitHub', url: URL_OF })]);
  answers['POST /new-workspace/folder'] = { status: 409, body: { error: 'x', problems: [{ code: 'name_used' }] } };
  const [none, folderData] = await hidden();
  expect([none, folderData.description, folderData.action]).toEqual([t('newWorkspace.toast.noWorkspace', { name: 'api' }), t('newWorkspace.error.nameUsed'), undefined]);
});
