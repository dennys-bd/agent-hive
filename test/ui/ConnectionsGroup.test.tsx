import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from '@/lib/toast';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConnectionsGroup } from '@/components/settings/ConnectionsGroup';
import { CLICKUP_KEYS } from '@/components/settings/clickup-keys';
import { JIRA_FORM_KEYS, REFUSAL_KEY, REFUSAL_RECONNECT_KEY, STATE_KEY } from '@/components/settings/JiraConnections';
import { type MessageKey, setLanguage, t } from '@/i18n';
import type { ClickupTeamStatus, JiraConnectError, JiraSiteStatus } from '../../src/types';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

const SITE = 'acme.atlassian.net';
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ACME: ClickupTeamStatus = { team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' };
const BETA: ClickupTeamStatus = { team: '9002', teamName: 'Beta', name: 'Ana Lima', state: 'connected' };
let listed: JiraSiteStatus[];
let teams: ClickupTeamStatus[];
let refusal: JiraConnectError | undefined;
let connecting: Promise<void> | undefined; // set: a ClickUp connect answers only once it resolves
const clickupAnswer = (url: string, method?: string): Response => {
  if (method === 'POST') teams = [ACME, BETA];
  if (method === 'DELETE') {
    teams = teams.filter((s) => url !== `/settings/clickup/teams/${s.team}`);
    return new Response(null, { status: 204 });
  }
  return json(teams);
};
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url.startsWith('/settings/clickup/teams')) {
    if (init?.method === 'POST') await connecting;
    return clickupAnswer(url, init?.method);
  }
  if (init?.method === 'POST') {
    if (refusal) return json({ error: refusal }, 400);
    listed = [{ site: SITE, state: 'connected', name: 'Ana' }];
    return json(listed[0]);
  }
  if (init?.method === 'DELETE') {
    listed = listed.filter((s) => url !== `/settings/jira/sites/${encodeURIComponent(s.site)}`);
    return new Response(null, { status: 204 });
  }
  return json(listed);
});

beforeEach(() => { setLanguage('pt'); listed = []; teams = []; refusal = undefined; connecting = undefined; fetchMock.mockClear(); vi.mocked(toast.error).mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

type User = ReturnType<typeof userEvent.setup>;

const fillAndSubmit = async (user: User, submit: string): Promise<void> => {
  const site = screen.getByLabelText(t(JIRA_FORM_KEYS.site));
  if (!(site as HTMLInputElement).readOnly) await user.type(site, 'https://Acme.atlassian.net/');
  await user.type(screen.getByLabelText(t(JIRA_FORM_KEYS.email)), 'ana@example.com');
  await user.type(screen.getByLabelText(t(JIRA_FORM_KEYS.token)), 'fake-token-817');
  await user.click(screen.getByRole('button', { name: submit }));
};

const addButton = (): HTMLElement => screen.getByRole('button', { name: t('settings.connections.add') });

// `+ conexão` › the service; the form opens once the menu handed the focus over. Radix's DropdownMenu opens from the keyboard under jsdom: a
// click on the trigger opens it only once per file (#292)
const openForm = async (user: User, service: MessageKey, field: MessageKey): Promise<HTMLElement> => {
  addButton().focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('menuitem', { name: t(service) }));
  return screen.findByLabelText(t(field));
};
const openJira = (user: User): Promise<HTMLElement> => openForm(user, 'settings.connections.jira', JIRA_FORM_KEYS.site);
const openClickup = (user: User): Promise<HTMLElement> => openForm(user, 'settings.connections.clickup', CLICKUP_KEYS.token);

const openAndFill = async (user: User): Promise<void> => {
  await openJira(user);
  await fillAndSubmit(user, t(JIRA_FORM_KEYS.submit));
};

test('the card renders with no GitHub source: no GitHub row, + conexão enabled, the empty line once no site is listed (#817)', async () => {
  render(<ConnectionsGroup />);
  expect(screen.getByRole('heading', { level: 2, name: t('settings.connections') })).toBeInTheDocument();
  expect(screen.queryByTestId('connection-row')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: t('settings.connections.add') })).toBeEnabled();
  expect(await screen.findByText(t('settings.connections.empty'))).toBeInTheDocument();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/settings/jira/sites'));
});

test('+ conexão opens the form; the empty line gives way and the token field is a password input (#817)', async () => {
  const user = userEvent.setup();
  render(<ConnectionsGroup />);
  await screen.findByText(t('settings.connections.empty'));
  expect(await openJira(user)).toHaveFocus();
  expect(screen.getByLabelText(t(JIRA_FORM_KEYS.token))).toHaveAttribute('type', 'password');
  expect(screen.getByRole('link', { name: t(JIRA_FORM_KEYS.tokenLink) })).toHaveAttribute('href', 'https://id.atlassian.com/manage-profile/security/api-tokens');
  expect(screen.queryByText(t('settings.connections.empty'))).not.toBeInTheDocument();
});

test('each listed site shows its state: a connected one with the account name (#817)', async () => {
  listed = [{ site: SITE, state: 'connected', name: 'Ana' }, { site: 'gone.atlassian.net', state: 'refused' }, { site: 'down.atlassian.net', state: 'unreachable' }];
  render(<ConnectionsGroup />);
  const sites = await screen.findAllByTestId('jira-site');
  expect(sites).toHaveLength(3);
  expect(within(sites[0]).getByText(SITE, { exact: false })).toBeInTheDocument();
  expect(within(sites[0]).getByText(t(STATE_KEY.connected, { name: 'Ana' }), { exact: false })).toBeInTheDocument();
  expect(within(sites[1]).getByText(t(STATE_KEY.refused), { exact: false })).toHaveClass('text-destructive');
  expect(within(sites[2]).getByText(t(STATE_KEY.unreachable), { exact: false })).toHaveClass('text-waiting');
  expect(within(sites[2]).getByText(t('settings.connections.jira.loginKept'), { exact: false })).toBeInTheDocument();
});

test('connecting adds the site; each refusal code shows its own copy inline, with no toast (#817)', async () => {
  const user = userEvent.setup();
  render(<ConnectionsGroup />);
  for (const code of ['invalid-site', 'refused', 'unreachable'] as const) {
    refusal = code;
    await openAndFill(user);
    expect(await screen.findByText(t(REFUSAL_KEY[code]))).toBeInTheDocument();
    if (code === 'invalid-site') expect(screen.getByLabelText(t(JIRA_FORM_KEYS.site))).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: t(JIRA_FORM_KEYS.cancel) }));
  }
  expect(toast.error).not.toHaveBeenCalled();
  refusal = undefined;
  await openAndFill(user);
  expect(await screen.findByText(t(STATE_KEY.connected, { name: 'Ana' }), { exact: false })).toBeInTheDocument();
  expect(screen.queryByLabelText(t(JIRA_FORM_KEYS.token))).not.toBeInTheDocument(); // the form closed
  expect(screen.queryByDisplayValue('fake-token-817')).not.toBeInTheDocument();
});

test('invalid-site points the site field at its message (#817)', async () => {
  const user = userEvent.setup();
  refusal = 'invalid-site';
  render(<ConnectionsGroup />);
  await openAndFill(user);
  const message = await screen.findByText(t(REFUSAL_KEY['invalid-site']));
  expect(screen.getByLabelText(t(JIRA_FORM_KEYS.site))).toHaveAttribute('aria-describedby', message.parentElement?.id);
});

test('reconnect opens the form in place of the row, site read-only, and a refusal says the login stays (#817)', async () => {
  const user = userEvent.setup();
  listed = [{ site: SITE, state: 'refused' }];
  render(<ConnectionsGroup />);
  await user.click(within(await screen.findByTestId('jira-site')).getByRole('button', { name: t(JIRA_FORM_KEYS.reconnect) }));
  expect(screen.queryByTestId('jira-site')).not.toBeInTheDocument();
  expect(screen.getByLabelText(t(JIRA_FORM_KEYS.site))).toHaveValue(SITE);
  expect(screen.getByLabelText(t(JIRA_FORM_KEYS.site))).toHaveAttribute('readonly');
  refusal = 'refused';
  await fillAndSubmit(user, t(JIRA_FORM_KEYS.reconnect));
  expect(await screen.findByText(t(REFUSAL_RECONNECT_KEY.refused))).toBeInTheDocument();
});

test('disconnect asks with the dialog, calls DELETE, and the site goes away (#817)', async () => {
  const user = userEvent.setup();
  listed = [{ site: SITE, state: 'connected', name: 'Ana' }];
  render(<ConnectionsGroup />);
  await user.click(within(await screen.findByTestId('jira-site')).getByRole('button', { name: t(JIRA_FORM_KEYS.disconnect) }));
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText(t('settings.connections.jira.offTitle', { site: SITE }))).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining(SITE), expect.objectContaining({ method: 'DELETE' }));
  await user.click(within(dialog).getByRole('button', { name: t(JIRA_FORM_KEYS.disconnect) }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/settings/jira/sites/${encodeURIComponent(SITE)}`, expect.objectContaining({ method: 'DELETE' })));
  await waitFor(() => expect(screen.queryByTestId('jira-site')).not.toBeInTheDocument());
});

test('+ conexão offers Jira and ClickUp; a new form opens after every row, and choosing the other service closes it (#1243)', async () => {
  const user = userEvent.setup();
  listed = [{ site: SITE, state: 'connected', name: 'Ana' }];
  teams = [ACME];
  render(<ConnectionsGroup />);
  const site = await screen.findByTestId('jira-site');
  const team = await screen.findByTestId('clickup-team');
  expect(site.compareDocumentPosition(team) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const jiraField = await openJira(user);
  expect(team.compareDocumentPosition(jiraField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const token = await openClickup(user);
  expect(token).toHaveFocus();
  expect(team.compareDocumentPosition(token) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByLabelText(t(JIRA_FORM_KEYS.site))).not.toBeInTheDocument();
});

test('cancelling either new form gives the focus back to + conexão (#1243)', async () => {
  const user = userEvent.setup();
  render(<ConnectionsGroup />);
  for (const open of [openJira, openClickup]) {
    await open(user);
    await user.click(screen.getByRole('button', { name: t('settings.cancel') }));
    await waitFor(() => expect(addButton()).toHaveFocus());
  }
});

test('connecting ClickUp lists every workspace the token reaches and closes the form with its token (#1243)', async () => {
  const user = userEvent.setup();
  render(<ConnectionsGroup />);
  expect(await screen.findByText(t('settings.connections.empty'))).toBeInTheDocument();
  await user.type(await openClickup(user), 'fake-clickup-token-1');
  expect(screen.queryByText(t('settings.connections.empty'))).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t(CLICKUP_KEYS.connect) }));
  expect(await screen.findAllByTestId('clickup-team')).toHaveLength(2);
  await waitFor(() => expect(screen.queryByLabelText(t(CLICKUP_KEYS.token))).not.toBeInTheDocument());
  expect(screen.queryByDisplayValue('fake-clickup-token-1')).not.toBeInTheDocument();
  expect(screen.queryByText(t('settings.connections.empty'))).not.toBeInTheDocument();
});

test('disconnecting a ClickUp workspace removes its row alone, and the last one brings the empty line back (#1243)', async () => {
  const user = userEvent.setup();
  teams = [ACME, BETA];
  render(<ConnectionsGroup />);
  for (const left of [1, 0]) {
    await user.click(within((await screen.findAllByTestId('clickup-team'))[0]).getByRole('button', { name: t(CLICKUP_KEYS.disconnect) }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: t(CLICKUP_KEYS.disconnect) }));
    await waitFor(() => expect(screen.queryAllByTestId('clickup-team')).toHaveLength(left));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  }
  expect(await screen.findByText(t('settings.connections.empty'))).toBeInTheDocument();
});

// Holds the next ClickUp connect; the answer lets it go
const holdConnect = (): (() => void) => {
  let release: () => void = () => {};
  connecting = new Promise((resolve) => { release = resolve; });
  return () => release();
};

test('a new connection that ends while a row is being reconnected leaves the focus where the user types (#1243)', async () => {
  const user = userEvent.setup();
  teams = [ACME];
  const release = holdConnect();
  render(<ConnectionsGroup />);
  await screen.findByTestId('clickup-team');
  await user.type(await openClickup(user), 'fake-clickup-token-1{Enter}');
  await user.click(within(screen.getByTestId('clickup-team')).getByRole('button', { name: t(CLICKUP_KEYS.reconnect) }));
  const [reconnect] = screen.getAllByLabelText(t(CLICKUP_KEYS.token));
  expect(reconnect).toHaveFocus();
  release();
  await waitFor(() => expect(screen.getAllByLabelText(t(CLICKUP_KEYS.token))).toEqual([reconnect]));
  expect(reconnect).toHaveFocus();
});

test('a reconnect that ends while the user fills a new form leaves the focus there (#1243)', async () => {
  const user = userEvent.setup();
  teams = [ACME];
  const release = holdConnect();
  render(<ConnectionsGroup />);
  await user.click(within(await screen.findByTestId('clickup-team')).getByRole('button', { name: t(CLICKUP_KEYS.reconnect) }));
  await user.type(screen.getByLabelText(t(CLICKUP_KEYS.token)), 'fake-clickup-token-1{Enter}');
  const site = await openJira(user);
  expect(site).toHaveFocus();
  release();
  expect(await screen.findAllByTestId('clickup-team')).toHaveLength(2);
  await waitFor(() => expect(screen.queryByLabelText(t(CLICKUP_KEYS.token))).not.toBeInTheDocument());
  expect(site).toHaveFocus();
});

test('a connect whose form the user left never closes the one they opened again (#1243)', async () => {
  const user = userEvent.setup();
  const release = holdConnect();
  render(<ConnectionsGroup />);
  await user.type(await openClickup(user), 'fake-clickup-token-1{Enter}');
  await openJira(user);
  await user.type(await openClickup(user), 'fake-clickup-token-2');
  release();
  expect(await screen.findAllByTestId('clickup-team')).toHaveLength(2);
  expect(screen.getByLabelText(t(CLICKUP_KEYS.token))).toHaveValue('fake-clickup-token-2');
});
