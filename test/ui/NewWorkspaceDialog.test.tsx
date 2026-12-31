import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NewWorkspaceDialog } from '@/components/new-workspace/NewWorkspaceDialog';
import { setLanguage, t } from '@/i18n';
import { type Creation, openNewWorkspace, resetNewWorkspace } from '@/lib/new-workspace';
import type { NewWorkspaceCheck } from '../../src/new-workspace-types';
import { type Answers, answerOf, LOCAL, serve, UBUNTU } from './machines-fixtures';
import { checkRoute, formOf, MACHINES } from './new-workspace-kit';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const good = (path: string, over: Partial<NewWorkspaceCheck> = {}): { body: NewWorkspaceCheck } => ({ body: { path, machine: 'local', isExistingFolder: false, problems: [], ...over } });
const onAddFolder = vi.fn();
const onClose = vi.fn();
const show = (creation: Creation = formOf(), workspaces = [{ path: '/work/hive', machine: 'local' as const }]) =>
  render(<NewWorkspaceDialog creation={creation} workspaces={workspaces} onClose={onClose} onAddFolder={onAddFolder} onOpenAccounts={vi.fn()} />);
const nameField = (): HTMLElement => screen.getByLabelText(t('newWorkspace.name'));
const parentField = (): HTMLElement => screen.getByLabelText(t('newWorkspace.parent'));
const create = (): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${t('newWorkspace.create')}`) });

beforeEach(() => { setLanguage('en'); openNewWorkspace(); vi.clearAllMocks(); });
afterEach(() => { resetNewWorkspace(); vi.unstubAllGlobals(); });

test('it starts on the name, in the last workspace\'s parent folder, and sends what was typed (#1400)', async () => {
  const user = userEvent.setup();
  const { asked, bodies } = serve({ ...MACHINES, [checkRoute({ name: 'api', parent: '/work' })]: good('/work/api'), 'POST /new-workspace/folder': new Promise(() => undefined) });
  show();
  expect(nameField()).toHaveFocus();
  expect(parentField()).toHaveValue('/work');
  expect(create()).toBeDisabled();
  await user.type(nameField(), 'api');
  await waitFor(() => expect(asked).toContain(checkRoute({ name: 'api', parent: '/work' })));
  expect(screen.getByText('/work/api')).toBeInTheDocument();
  expect(create()).toBeEnabled();
  await user.click(create());
  expect(bodies.at(-1)).toEqual({ name: 'api', parent: '/work', machine: 'local' });
});

test('with no workspace it proposes the home (#1400)', () => {
  serve({ ...MACHINES });
  show(formOf(), []);
  expect(parentField()).toHaveValue('~');
});

test('a problem is said under its field and holds the button; checking again asks again (#1400)', async () => {
  const user = userEvent.setup();
  const route = checkRoute({ name: 'hive', parent: '/work' });
  const answers: Answers = { ...MACHINES, [route]: good('/work/hive', { problems: [{ code: 'name_used' }, { code: 'no_identity' }] }) };
  const { asked } = serve(answers);
  show();
  await user.type(nameField(), 'hive');
  expect(await screen.findByText(t('newWorkspace.error.nameUsed'))).toBeInTheDocument();
  expect(nameField()).toHaveAttribute('aria-invalid', 'true');
  expect(create()).toBeDisabled();
  answers[route] = good('/work/hive');
  await user.click(screen.getByRole('button', { name: t('newWorkspace.checkAgain') }));
  // the old answer goes on the click, so only the second request says the folder was looked at again
  await waitFor(() => expect(asked.filter((each) => each === route)).toHaveLength(2));
  await waitFor(() => expect(create()).toBeEnabled());
  expect(parentField()).toHaveFocus();
});

test('a folder that is not empty can be added as it is; an empty one is only said (#1400)', async () => {
  const user = userEvent.setup();
  serve({
    ...MACHINES, [checkRoute({ name: 'full', parent: '/work' })]: good('/work/full', { problems: [{ code: 'not_empty' }] }),
    [checkRoute({ name: 'fulle', parent: '/work' })]: good('/work/fulle', { isExistingFolder: true }),
  });
  show();
  await user.type(nameField(), 'full');
  await user.click(await screen.findByRole('button', { name: 'add the folder as it is' }));
  expect(onAddFolder).toHaveBeenCalledWith({ path: '/work/full', machine: 'local', name: 'full' });
  await user.type(nameField(), 'e');
  expect(await screen.findByText(t('newWorkspace.folderEmpty'))).toBeInTheDocument();
  expect(create()).toBeEnabled();
});

test('an answer to an older value is dropped (#1400)', async () => {
  const user = userEvent.setup();
  let late = (_reply: ReturnType<typeof good>): void => undefined;
  serve({ ...MACHINES, [checkRoute({ name: 'a', parent: '/work' })]: new Promise((resolve) => { late = resolve; }), [checkRoute({ name: 'ab', parent: '/work' })]: good('/work/ab') });
  const { container } = show();
  await user.type(nameField(), 'a');
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('name=a&'))).toBe(true));
  await user.type(nameField(), 'b');
  late(good('/work/a', { problems: [{ code: 'name_used' }] }));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('name=ab&'))).toBe(true));
  expect(container.ownerDocument.body).not.toHaveTextContent(t('newWorkspace.error.nameUsed'));
});

test('a refused folder brings back what was typed with the refusal, until an edit (#1400)', async () => {
  const user = userEvent.setup();
  serve({ ...MACHINES });
  show(formOf({ form: { name: 'api', parent: '/opt', machine: 'local' }, failure: { code: 'folder', problems: [], words: 'gpg failed' } }));
  expect([nameField(), parentField()].map((field) => (field as HTMLInputElement).value)).toEqual(['api', '/opt']);
  expect(screen.getByText(t('newWorkspace.folderFailed', { words: 'gpg failed' }))).toBeInTheDocument();
  await user.type(nameField(), 'x');
  expect(screen.queryByText(/gpg failed/)).not.toBeInTheDocument();
});

test('on a Windows with WSL the folder says its machine, as a row of Settings does (#1400)', async () => {
  const user = userEvent.setup();
  const { asked } = serve({ 'GET /machines': { body: answerOf([LOCAL, UBUNTU]) } });
  show(formOf(), []);
  await user.type(nameField(), 'api');
  await user.clear(parentField());
  await user.click(parentField());
  await user.paste('\\\\wsl.localhost\\Ubuntu-24.04\\home\\me');
  expect(await screen.findByRole('switch', { name: t('settings.workspaces.wsl.switch', { workspace: 'api' }) })).toBeChecked();
  await waitFor(() => expect(parentField()).toHaveValue('/home/me'));
  await waitFor(() => expect(asked).toContain(checkRoute({ name: 'api', parent: '/home/me', machine: 'wsl:Ubuntu-24.04' })));
});
