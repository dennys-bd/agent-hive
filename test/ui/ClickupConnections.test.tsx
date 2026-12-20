import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { ClickupConnections } from '@/components/settings/ClickupConnections';
import { CLICKUP_TOKENS_URL, ClickupConnectForm } from '@/components/settings/ClickupConnectForm';
import { CLICKUP_KEYS, CLICKUP_REFUSAL_KEY, CLICKUP_REFUSAL_RECONNECT_KEY } from '@/components/settings/clickup-keys';
import type { ClickupConnectOutcome, ClickupLogin, ClickupTeams } from '@/hooks/use-clickup-teams';
import { setLanguage, t } from '@/i18n';
import type { ClickupTeamStatus } from '../../src/types';

const TOKEN = 'fake-clickup-token-1';
const ACME: ClickupTeamStatus = { team: '9001', teamName: 'Acme', name: 'Ana Lima', state: 'connected' };
const BETA: ClickupTeamStatus = { team: '9002', teamName: 'Beta', name: 'Ana Lima', state: 'refused' };
const connect = vi.fn<(login: ClickupLogin) => Promise<ClickupConnectOutcome>>();
const disconnect = vi.fn<(team: string) => Promise<void>>();
const onClose = vi.fn();
const of = (teams: ClickupTeamStatus[]): ClickupTeams => ({ teams, connect, disconnect });
const tokenField = (): HTMLElement => screen.getByLabelText(t(CLICKUP_KEYS.token));
const button = (name: string, root: HTMLElement = document.body): HTMLElement => within(root).getByRole('button', { name });

beforeEach(() => {
  setLanguage('pt');
  connect.mockReset().mockResolvedValue('connected');
  disconnect.mockReset().mockResolvedValue(undefined);
  onClose.mockReset();
});

test('each row names the workspace, the user and its state, only the state in its tone, and describes its buttons (#1243)', () => {
  render(<ClickupConnections clickup={of([ACME, BETA, { ...ACME, team: '9003', teamName: 'Gama', state: 'no-access' }, { ...ACME, team: '9004', teamName: 'Orla', state: 'unreachable' }])} />);
  const kept = t('settings.connections.clickup.loginKept');
  const lines = [
    `Acme · ${t('settings.connections.clickup.connected', { name: 'Ana Lima' })}`,
    `Beta · Ana Lima · ${t('settings.connections.clickup.refused')}`,
    `Gama · Ana Lima · ${t('settings.connections.clickup.noAccess')} · ${kept}`,
    `Orla · Ana Lima · ${t('settings.connections.clickup.unreachable')} · ${kept}`,
  ];
  const rows = screen.getAllByTestId('clickup-team');
  expect(rows).toHaveLength(lines.length);
  for (const [i, row] of rows.entries()) {
    for (const name of [t(CLICKUP_KEYS.reconnect), t(CLICKUP_KEYS.disconnect)]) expect(button(name, row)).toHaveAccessibleDescription(lines[i]);
  }
  expect(screen.getByText(t('settings.connections.clickup.refused'))).toHaveClass('text-destructive');
  expect(screen.getByText(t('settings.connections.clickup.noAccess'))).toHaveClass('text-waiting');
  expect(screen.getByText(t('settings.connections.clickup.unreachable'))).toHaveClass('text-waiting');
});

test('the new form has one password field, focused, with its hint and the link to ClickUp\'s token page, and submits the token (#1243)', async () => {
  const user = userEvent.setup();
  render(<ClickupConnectForm onSubmit={connect} onClose={onClose} />);
  expect(tokenField()).toHaveAttribute('type', 'password');
  expect(tokenField()).toHaveFocus();
  expect(tokenField()).toHaveAccessibleDescription(expect.stringContaining(t('settings.connections.clickup.tokenHint')));
  expect(screen.getByRole('link', { name: t('settings.connections.clickup.tokenLink') })).toHaveAttribute('href', CLICKUP_TOKENS_URL);
  await user.type(tokenField(), TOKEN);
  await user.click(button(t(CLICKUP_KEYS.connect)));
  expect(connect).toHaveBeenCalledWith({ token: TOKEN });
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

test('each refusal shows its own copy under the field and describes it; only unreachable leaves the field valid (#1243)', async () => {
  const user = userEvent.setup();
  render(<ClickupConnectForm onSubmit={connect} onClose={onClose} />);
  await user.type(tokenField(), TOKEN);
  for (const code of ['refused', 'no-team', 'unreachable'] as const) {
    connect.mockResolvedValue(code);
    await user.click(button(t(CLICKUP_KEYS.connect)));
    const text = t(CLICKUP_REFUSAL_KEY[code]);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
    expect(tokenField()).toHaveAccessibleDescription(expect.stringContaining(text));
    if (code === 'unreachable') expect(tokenField()).not.toHaveAttribute('aria-invalid');
    else expect(tokenField()).toHaveAttribute('aria-invalid', 'true');
  }
  expect(onClose).not.toHaveBeenCalled();
});

test('a failed connect, which showed its toast, keeps the form open with no refusal (#1243)', async () => {
  const user = userEvent.setup();
  connect.mockResolvedValue('failed');
  render(<ClickupConnectForm onSubmit={connect} onClose={onClose} />);
  await user.type(tokenField(), `${TOKEN}{Enter}`);
  await waitFor(() => expect(button(t(CLICKUP_KEYS.connect))).toBeEnabled());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
});

test('while connecting the form cannot be submitted, edited or cancelled; Escape cancels it otherwise, and Settings never sees the key (#1243)', async () => {
  const user = userEvent.setup();
  const seen = vi.fn((e: KeyboardEvent) => e.defaultPrevented);
  document.addEventListener('keydown', seen);
  let answer: (outcome: ClickupConnectOutcome) => void = () => {};
  connect.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  render(<ClickupConnectForm onSubmit={connect} onClose={onClose} />);
  await user.type(tokenField(), `${TOKEN}{Enter}`);
  expect(button(t('settings.connections.clickup.connecting'))).toBeDisabled();
  expect(button(t(CLICKUP_KEYS.cancel))).toBeDisabled();
  expect(tokenField()).toHaveAttribute('readonly');
  await user.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  answer('refused');
  await screen.findByRole('alert');
  await user.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledOnce();
  expect(seen.mock.results.slice(-2).map((r) => r.value)).toEqual([true, true]);
  document.removeEventListener('keydown', seen);
});

test('reconnect takes the row\'s place with the workspace read-only, sends its team, and a refusal says the login stays (#1243)', async () => {
  const user = userEvent.setup();
  connect.mockResolvedValue('no-team');
  render(<ClickupConnections clickup={of([ACME, BETA])} />);
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getAllByTestId('clickup-team')[1]));
  expect(screen.getAllByTestId('clickup-team')).toHaveLength(1);
  expect(screen.getByLabelText(t('settings.connections.clickup.team'))).toHaveValue('Beta');
  expect(screen.getByLabelText(t('settings.connections.clickup.team'))).toHaveAttribute('readonly');
  expect(tokenField()).toHaveFocus();
  expect(tokenField()).toHaveAccessibleDescription(expect.stringContaining(t('settings.connections.clickup.tokenHintReconnect')));
  await user.type(tokenField(), `${TOKEN}{Enter}`);
  expect(connect).toHaveBeenCalledWith({ token: TOKEN, team: '9002' });
  expect(await screen.findByText(t(CLICKUP_REFUSAL_RECONNECT_KEY['no-team'], { team: 'Beta' }))).toBeInTheDocument();
});

test('cancelling a reconnect gives the focus back to its row\'s reconnect button (#1243)', async () => {
  const user = userEvent.setup();
  render(<ClickupConnections clickup={of([ACME, BETA])} />);
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getAllByTestId('clickup-team')[1]));
  await user.click(button(t(CLICKUP_KEYS.cancel)));
  const rows = screen.getAllByTestId('clickup-team');
  expect(rows).toHaveLength(2);
  expect(button(t(CLICKUP_KEYS.reconnect), rows[1])).toHaveFocus();
});

test('moving from a reopened reconnect to another row\'s keeps the focus on the new form\'s token (#1243)', async () => {
  const user = userEvent.setup();
  render(<ClickupConnections clickup={of([ACME, BETA])} />);
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getAllByTestId('clickup-team')[1]));
  await user.click(button(t(CLICKUP_KEYS.cancel)));
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getAllByTestId('clickup-team')[1]));
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getByTestId('clickup-team'))); // Acme's, the only row left
  expect(screen.getByLabelText(t('settings.connections.clickup.team'))).toHaveValue('Acme');
  expect(tokenField()).toHaveFocus();
});

test('a reconnect that ends after another row\'s form opened leaves that form open (#1243)', async () => {
  const user = userEvent.setup();
  let answer: (outcome: ClickupConnectOutcome) => void = () => {};
  connect.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  render(<ClickupConnections clickup={of([ACME, BETA])} />);
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getAllByTestId('clickup-team')[0]));
  await user.type(tokenField(), `${TOKEN}{Enter}`);
  await user.click(button(t(CLICKUP_KEYS.reconnect), screen.getByTestId('clickup-team'))); // Beta's, the only row left
  answer('connected');
  await waitFor(() => expect(screen.getByLabelText(t('settings.connections.clickup.team'))).toHaveValue('Beta'));
  expect(screen.getAllByTestId('clickup-team')).toHaveLength(1);
});

test('disconnect asks first, naming the workspace, then runs (#1243)', async () => {
  const user = userEvent.setup();
  render(<ClickupConnections clickup={of([ACME, BETA])} />);
  await user.click(button(t(CLICKUP_KEYS.disconnect), screen.getAllByTestId('clickup-team')[0]));
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText(t('settings.connections.clickup.offTitle', { team: 'Acme' }))).toBeInTheDocument();
  expect(within(dialog).getByText(t('settings.connections.clickup.offMessage'))).toBeInTheDocument();
  expect(disconnect).not.toHaveBeenCalled();
  await user.click(button(t(CLICKUP_KEYS.disconnect), dialog));
  expect(disconnect).toHaveBeenCalledWith('9001');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
});
