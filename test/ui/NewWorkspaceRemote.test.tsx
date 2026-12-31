import { render, screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NewWorkspaceDialog } from '@/components/new-workspace/NewWorkspaceDialog';
import { setLanguage, t } from '@/i18n';
import { openNewWorkspace, resetNewWorkspace } from '@/lib/new-workspace';
import type { RemoteAccount, RemoteAccounts } from '../../src/new-workspace-types';
import { type Answers, serve } from './machines-fixtures';
import { checkRoute, formOf, MACHINES } from './new-workspace-kit';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const ANA: RemoteAccount = { host: 'github.com', login: 'ana', from: 'hive' };
const BIA: RemoteAccount = { host: 'gitlab.com', login: 'bia', from: 'machine' };
const accounts = (over: Partial<RemoteAccounts> = {}) => ({ body: { accounts: [ANA, BIA], missing: [], unread: [], ...over } });
const ACCOUNTS = 'GET /new-workspace/accounts?machine=local';
const ownersRoute = (account: RemoteAccount): string => `GET /new-workspace/owners?${new URLSearchParams({ machine: 'local', ...account })}`;
const repoRoute = (account: RemoteAccount, owner: string, name: string): string => `GET /new-workspace/repository?${new URLSearchParams({ machine: 'local', ...account, owner, name })}`;
const BASE: Answers = {
  ...MACHINES, [checkRoute({ name: 'api', parent: '/work' })]: { body: { path: '/work/api', machine: 'local', isExistingFolder: false, problems: [] } }, [ACCOUNTS]: accounts(),
  [ownersRoute(ANA)]: { body: { owners: [{ path: 'ana', kind: 'personal' }, { path: 'acme', kind: 'organization' }] } },
  [ownersRoute(BIA)]: { body: { owners: [{ path: 'bia', kind: 'personal' }, { path: 'team/web', kind: 'subgroup' }] } },
};
const onOpenAccounts = vi.fn();
const create = (): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${t('newWorkspace.create')}`) });
const select = (key: 'newWorkspace.account' | 'newWorkspace.owner'): HTMLElement => screen.getByRole('combobox', { name: t(key) });
const repository = (): HTMLElement => screen.getByLabelText(t('newWorkspace.repo'));

async function open(answers: Answers): Promise<{ user: UserEvent; asked: string[]; bodies: unknown[] }> {
  const user = userEvent.setup();
  const served = serve(answers);
  render(<NewWorkspaceDialog creation={formOf()} workspaces={[{ path: '/work/hive', machine: 'local' }]} onClose={vi.fn()} onAddFolder={vi.fn()} onOpenAccounts={onOpenAccounts} />);
  await user.type(screen.getByLabelText(t('newWorkspace.name')), 'api');
  expect(served.asked).not.toContain(ACCOUNTS); // read only once the remote is on
  await user.click(screen.getByRole('switch', { name: t('newWorkspace.remote') }));
  return { user, ...served };
}
const pick = async (user: UserEvent, key: Parameters<typeof select>[0], option: RegExp): Promise<void> => {
  await user.click(select(key));
  await user.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => { setLanguage('en'); openNewWorkspace(); vi.clearAllMocks(); });
afterEach(() => { resetNewWorkspace(); vi.unstubAllGlobals(); });

test('the remote starts private, on the first account, under the workspace\'s name, and is sent with the form (#1400)', async () => {
  const { user, bodies } = await open({ ...BASE, 'POST /new-workspace/folder': { body: { path: '/work/api', machine: 'local' } }, 'POST /new-workspace/workspace': { body: { ok: true } }, 'POST /new-workspace/remote': new Promise(() => undefined) });
  await waitFor(() => expect(create()).toBeEnabled());
  expect(repository()).toHaveValue('api');
  expect(screen.getByText('github.com/ana/api')).toBeInTheDocument();
  await pick(user, 'newWorkspace.owner', /acme/);
  await user.click(screen.getByRole('radio', { name: t('newWorkspace.public') }));
  await user.click(create());
  await waitFor(() => expect(bodies.at(-1)).toEqual({ workspace: 'api', remote: { account: ANA, owner: 'acme', repository: 'api', isPrivate: false } }));
});

test('the repository follows the name until it is edited, and another account takes the owner with it (#1400)', async () => {
  const { user } = await open(BASE);
  const name = screen.getByLabelText(t('newWorkspace.name'));
  await user.type(name, 's');
  expect(repository()).toHaveValue('apis');
  await waitFor(() => expect(repository()).toBeEnabled());
  await user.clear(repository());
  await user.type(repository(), 'web');
  await user.type(name, 'x');
  expect(repository()).toHaveValue('web');
  await pick(user, 'newWorkspace.owner', /acme/);
  await pick(user, 'newWorkspace.account', /bia/);
  expect(await screen.findByText('gitlab.com/bia/web')).toBeInTheDocument();
});

test('a repository that exists, or whose name cannot be one, holds the button (#1400)', async () => {
  const { user } = await open({ ...BASE, [repoRoute(ANA, 'ana', 'api')]: { body: { isTaken: true } } });
  expect(await screen.findByText(t('newWorkspace.error.repoTaken', { repo: 'ana/api', host: 'GitHub' }))).toBeInTheDocument();
  expect(create()).toBeDisabled();
  await user.type(repository(), '/b');
  expect(await screen.findByText(t('newWorkspace.error.repoFormat'))).toBeInTheDocument();
  expect(create()).toBeDisabled();
});

test('owners that cannot be read leave the account itself, and can be asked again (#1400)', async () => {
  const answers: Answers = { ...BASE, [ownersRoute(ANA)]: { status: 500, body: { error: 'no' } } };
  const { user } = await open(answers);
  expect(await screen.findByText(t('newWorkspace.owners.failed.github', { account: 'ana' }))).toBeInTheDocument();
  expect(create()).toBeEnabled();
  answers[ownersRoute(ANA)] = BASE[ownersRoute(ANA)];
  await user.click(screen.getByRole('button', { name: t('newWorkspace.tryAgain') }));
  await pick(user, 'newWorkspace.owner', /acme/);
});

test('with no account, or with accounts that cannot be read, the workspace can still be local (#1400)', async () => {
  const { user } = await open({ ...BASE, [ACCOUNTS]: accounts({ accounts: [] }) });
  await user.click(await screen.findByRole('button', { name: 'settings › execution › accounts' }));
  expect(onOpenAccounts).toHaveBeenCalled();
  expect(create()).toBeDisabled();
  await user.click(screen.getByRole('button', { name: t('newWorkspace.localOnly') }));
  expect(screen.getByRole('switch', { name: t('newWorkspace.remote') })).not.toBeChecked();
  expect(create()).toBeEnabled();
});

test('a failed read of the accounts says so and is asked again (#1400)', async () => {
  const answers: Answers = { ...BASE, [ACCOUNTS]: { status: 500, body: { error: 'no' } } };
  const { user } = await open(answers);
  expect(await screen.findByText(t('newWorkspace.accounts.failed'))).toBeInTheDocument();
  answers[ACCOUNTS] = accounts();
  await user.click(screen.getByRole('button', { name: t('newWorkspace.tryAgain') }));
  await waitFor(() => expect(create()).toBeEnabled());
});

test('a missing tool leaves its accounts out, both missing leave no field, and unread logins are said (#1400)', async () => {
  const answers: Answers = { ...BASE, [ACCOUNTS]: accounts({ missing: ['gh'] }) };
  const { user } = await open(answers);
  expect(await screen.findByText('gitlab.com/bia/api')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: t('newWorkspace.tool.install', { tool: 'gh' }) })).toBeInTheDocument();
  answers[ACCOUNTS] = accounts({ missing: ['gh', 'glab'] });
  await user.click(screen.getByRole('button', { name: t('newWorkspace.checkAgain') }));
  expect(await screen.findByText(t('newWorkspace.tools.missing', { machine: 'on this machine' }))).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  answers[ACCOUNTS] = accounts({ accounts: [ANA], unread: ['gh', 'glab'] });
  await user.click(screen.getByRole('button', { name: t('newWorkspace.checkAgain') }));
  expect(await screen.findByText(t('newWorkspace.logins.failed', { machine: 'on this machine' }))).toBeInTheDocument();
  expect(create()).toBeEnabled();
});

test('an owner chosen under an account is not carried to the one that takes its place (#1400)', async () => {
  const carla: RemoteAccount = { ...ANA, login: 'carla' };
  const answers: Answers = { ...BASE, [ACCOUNTS]: accounts({ missing: ['glab'] }) };
  const { user } = await open(answers);
  await waitFor(() => expect(create()).toBeEnabled());
  await pick(user, 'newWorkspace.owner', /acme/);
  answers[ACCOUNTS] = accounts({ accounts: [carla], missing: ['glab'] });
  await user.click(screen.getByRole('button', { name: t('newWorkspace.checkAgain') }));
  expect(await screen.findByText('github.com/carla/api')).toBeInTheDocument();
});
