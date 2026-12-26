import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GitForWindowsLine } from '@/components/settings/GitForWindowsLine';
import { setLanguage } from '@/i18n';
import { emitMachineInstall } from '@/lib/machine-events';
import { useMachines } from '@/lib/machines';
import { toast } from '@/lib/toast';
import type { HostFacts, MachineInstallState, MachineStatus, WingetTool } from '../../src/types.js';
import { type Answers, answerOf, lack, LOCAL, type Reply, serve } from './machines-fixtures.js';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
beforeEach(() => { setLanguage('en'); vi.mocked(toast.error).mockClear(); });
afterEach(() => vi.unstubAllGlobals());

type Place = 'workspaces' | 'card' | 'languages';
const NO_WSL: HostFacts = { wsl: false, defaultDistro: undefined };
const NO_GIT: MachineStatus = { ...LOCAL, lacks: [lack('git', 'blocking'), ...LOCAL.lacks] };
const JOBS = 'GET /machines/local/installs';
const INSTALL = 'POST /machines/local/installs/git';
const CHECK = 'POST /tools/check';
const jobs = (tool: WingetTool, state: MachineInstallState): Reply => ({ body: { installs: [{ tool, command: 'x', state }] } });
const FAILED: MachineInstallState = { state: 'failed', exitCode: 1, lines: [] };
const FAILED_TEXT = 'winget stopped before it finished: try again, or install from the site';

// One read for every line, as a Settings section holds it. data-answered: the read settled, so an empty place is meant
function Lines({ places }: { places: readonly Place[] }) {
  const read = useMachines();
  return (
    <div data-testid="lines" data-answered={read.machines !== undefined}>
      {places.map((place) => <section key={place} aria-label={place}><GitForWindowsLine read={read} place={place} /></section>)}
    </div>
  );
}
function show(places: readonly Place[] = ['workspaces'], reply: Reply = { body: answerOf([NO_GIT], NO_WSL) }, more: Answers = {}) {
  const answers: Answers = { 'GET /machines': reply, ...more };
  return { answers, ...serve(answers), ...render(<Lines places={places} />) };
}
const answered = () => waitFor(() => expect(screen.getByTestId('lines')).toHaveAttribute('data-answered', 'true'));
const at = (place: Place) => within(screen.getByRole('region', { name: place }));
const finish = (state: MachineInstallState): void => { act(() => emitMachineInstall({ machine: 'local', tool: 'git', state })); };
const comeBack = (): void => { act(() => { window.dispatchEvent(new Event('focus')); }); };

test('each place says why it needs Git, with the site and install, and never names WSL, in both languages', async () => {
  const words: Record<'en' | 'pt', Record<Place, string>> = {
    en: {
      workspaces: 'workspaces need Git for Windows, and no task starts without it:',
      card: 'it needs Git for Windows, and no task starts here without it:',
      languages: 'installing needs Git for Windows, which brings unzip and tar:',
    },
    pt: {
      workspaces: 'os workspaces precisam do Git for Windows, e nenhuma tarefa inicia sem ele:',
      card: 'precisa do Git for Windows, e nenhuma tarefa daqui inicia sem ele:',
      languages: 'instalar precisa do Git for Windows, que traz o unzip e o tar:',
    },
  };
  for (const [language, install] of [['en', 'install'], ['pt', 'instalar']] as const) {
    setLanguage(language);
    const { unmount } = show(['workspaces', 'card', 'languages']);
    await answered();
    for (const place of ['workspaces', 'card', 'languages'] as const) {
      expect(at(place).getByText(words[language][place])).toBeInTheDocument();
      expect(at(place).getByRole('link', { name: 'gitforwindows.org' })).toHaveAttribute('href', 'https://gitforwindows.org');
      expect(at(place).getByRole('button', { name: install })).toBeEnabled();
    }
    expect(screen.getByTestId('lines')).not.toHaveTextContent('WSL');
    unmount();
  }
});

test('an optional lack shows it too: no workspace may be there yet', async () => {
  show(['workspaces'], { body: answerOf([{ ...NO_GIT, used: false, lacks: [lack('git')] }], NO_WSL) });
  expect(await screen.findByRole('link', { name: 'gitforwindows.org' })).toBeInTheDocument();
});

test.each<[string, Reply]>([
  ['wsl true', { body: answerOf([NO_GIT]) }],
  ['no facts, off Windows', { body: { machines: [NO_GIT] } }],
  ['a failed read', { status: 500, body: { error: 'x' } }],
  ['Git there', { body: answerOf([LOCAL], NO_WSL) }],
])('%s shows nothing, the frame of the languages card included', async (_name, reply) => {
  show(['workspaces', 'languages'], reply);
  await answered();
  expect(screen.getByRole('region', { name: 'workspaces' })).toBeEmptyDOMElement();
  expect(screen.getByRole('region', { name: 'languages' })).toBeEmptyDOMElement();
});

test('install runs the job, cancel ends it and brings install back', async () => {
  const user = userEvent.setup();
  const { asked } = show();
  await user.click(await screen.findByRole('button', { name: 'install' }));
  expect(asked).toContain(INSTALL);
  expect(screen.getByRole('status')).toHaveTextContent('installing through winget…');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'cancel' }));
  expect(asked).toContain('DELETE /machines/local/installs/git');
  finish({ state: 'cancelled' });
  expect(await screen.findByRole('button', { name: 'install' })).toBeEnabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each<[string, MachineInstallState, string]>([
  ['a failed job', FAILED, FAILED_TEXT],
  ['a job that ended with no Git found', { state: 'done', found: false }, 'winget finished, but the Hive does not find Git for Windows: try again, or install from the site'],
])('%s says so under the line, with the site and install still there', async (_name, state, text) => {
  show(['workspaces'], undefined, { [JOBS]: jobs('git', state) });
  expect(await screen.findByRole('alert')).toHaveTextContent(text);
  expect(screen.getByRole('link', { name: 'gitforwindows.org' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'install' })).toBeEnabled();
});

test('a job that ends well takes the line from every place, with no install in between', async () => {
  const user = userEvent.setup();
  const { answers } = show(['workspaces', 'card', 'languages']);
  await answered();
  await user.click(at('languages').getByRole('button', { name: 'install' }));
  let settle: (reply: Reply) => void = () => undefined;
  answers['GET /machines'] = new Promise<Reply>((resolve) => { settle = resolve; });
  finish({ state: 'done', found: true });
  expect(screen.queryByRole('button', { name: 'install' })).not.toBeInTheDocument();
  settle({ body: answerOf([LOCAL], NO_WSL) });
  await waitFor(() => { for (const region of screen.getAllByRole('region')) expect(region).toBeEmptyDOMElement(); });
});

test('another tool\'s job disables install', async () => {
  show(['workspaces'], undefined, { [JOBS]: jobs('gh', { state: 'running' }) });
  await waitFor(() => expect(screen.getByRole('button', { name: 'install' })).toBeDisabled());
});

test('with no winget there is the link alone, whatever job is held', async () => {
  const { asked } = show(['workspaces'], { body: answerOf([NO_GIT], { ...NO_WSL, winget: false }) }, { [JOBS]: jobs('git', FAILED) });
  expect(await screen.findByRole('link', { name: 'gitforwindows.org' })).toBeInTheDocument();
  await waitFor(() => expect(asked).toContain(JOBS));
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('after the site was opened, coming back checks again, one check at a time, and a Git found takes the line away', async () => {
  const user = userEvent.setup();
  const { answers, asked } = show();
  const link = await screen.findByRole('link', { name: 'gitforwindows.org' });
  const checks = () => asked.filter((route) => route === CHECK).length;
  comeBack();
  expect(checks()).toBe(0); // the site was not opened
  await user.click(link);
  let settle: (reply: Reply) => void = () => undefined;
  answers[CHECK] = new Promise<Reply>((resolve) => { settle = resolve; });
  comeBack();
  comeBack();
  expect(checks()).toBe(1);
  settle({ body: answerOf([LOCAL], NO_WSL) });
  await waitFor(() => expect(screen.getByRole('region')).toBeEmptyDOMElement());
  comeBack();
  expect(checks()).toBe(1); // the line is gone, and its listener with it
});

test('a check that fails is a toast, and the next return checks again', async () => {
  const user = userEvent.setup();
  const { asked } = show(['workspaces'], undefined, { [CHECK]: { status: 500, body: { error: 'x' } } });
  await user.click(await screen.findByRole('link', { name: 'gitforwindows.org' }));
  comeBack();
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  comeBack();
  await waitFor(() => expect(asked.filter((route) => route === CHECK)).toHaveLength(2));
});

test('two lines of one page follow one job: one is read aloud, and the focus stays with the line last pressed', async () => {
  const user = userEvent.setup();
  show(['workspaces', 'card']);
  await answered();
  await user.click(at('workspaces').getByRole('button', { name: 'install' }));
  expect(at('workspaces').getByRole('button', { name: 'cancel' })).toHaveFocus();
  expect(at('card').getByText('installing through winget…')).toBeInTheDocument();
  expect(screen.getAllByRole('status')).toHaveLength(1);
  finish(FAILED);
  await waitFor(() => expect(at('workspaces').getByRole('button', { name: 'install' })).toHaveFocus());
  expect(screen.getAllByText(FAILED_TEXT)).toHaveLength(2);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  await user.click(at('card').getByRole('button', { name: 'install' }));
  expect(at('card').getByRole('button', { name: 'cancel' })).toHaveFocus();
});
