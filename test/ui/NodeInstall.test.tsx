import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NodeInstall } from '@/components/settings/NodeInstall';
import { setLanguage, t } from '@/i18n';
import { toast } from '@/lib/toast';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

// #1327: what "how to install" opens under a distro's Node line, from the route of #1338
const COMMAND = 'sudo apt install -y nodejs';
const PAGE = 'https://nodejs.org/en/download';
let answer: { status: number; body: unknown };
const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('en'); fetchMock.mockClear(); vi.mocked(toast.error).mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

const how = () => screen.getByRole('button', { name: 'how to install' });
async function open() {
  const user = userEvent.setup();
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true }); // after setup, which installs its own
  render(<NodeInstall machine="wsl:Ubuntu 24" />);
  expect(how()).toHaveAttribute('aria-expanded', 'false');
  await user.click(how());
  return { user, writeText };
}

test('it reads the distro\'s installs, shows Node\'s command as text and copies it; a second click closes it', async () => {
  answer = { status: 200, body: { installs: [{ tool: 'git', url: PAGE, command: 'sudo apt install -y git' }, { tool: 'node', url: PAGE, command: COMMAND }] } };
  const { user, writeText } = await open();
  expect(await screen.findByText(COMMAND)).toBeInTheDocument();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/machines/wsl%3AUbuntu%2024/installs']);
  expect(how()).toHaveAttribute('aria-expanded', 'true');
  await user.click(screen.getByRole('button', { name: 'copy the command' }));
  expect(writeText).toHaveBeenCalledWith(COMMAND);
  expect(await screen.findByRole('button', { name: 'copied' })).toBeInTheDocument();
  await user.click(how());
  expect(screen.queryByText(COMMAND)).not.toBeInTheDocument();
});

test('with no command it links the installation page', async () => {
  answer = { status: 200, body: { installs: [{ tool: 'node', url: PAGE }] } };
  await open();
  expect(await screen.findByRole('link', { name: 'installation page' })).toHaveAttribute('href', PAGE);
});

test.each<[string, number, unknown, () => string]>([
  ['a stopped distro', 409, { error: 'server words', reason: 'stopped' }, () => t('machine.status.stopped', { distro: 'Ubuntu 24' })],
  ['another refusal', 500, { error: 'server words' }, () => t('settings.workspaces.machineCheckFailed')],
  ['an answer with no Node', 200, { installs: [] }, () => t('settings.workspaces.machineCheckFailed')],
  ['a malformed answer', 200, null, () => t('settings.workspaces.machineCheckFailed')],
])('%s is a toast in the page\'s words, and it closes', async (_name, status, body, text) => {
  answer = { status, body };
  await open();
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text()));
  expect(how()).toHaveAttribute('aria-expanded', 'false');
});
