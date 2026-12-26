import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runRefusalToast } from '@/components/run-refusal-toast';
import { Toaster } from '@/components/ui/sonner';
import { setLanguage } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { toast } from '@/lib/toast';
import { answerOf, LOCAL, type Reply, serve } from './machines-fixtures.js';

const openSettings = vi.fn();
beforeEach(() => { setLanguage('en'); openSettings.mockClear(); });
// The toast's buttons are clicked with fireEvent: once the focused element was removed, jsdom gives the next focus the document as relatedTarget, which sonner then tries to focus; a browser gives null
// sonner keeps its toasts outside React: one left open would show in the next test
afterEach(() => { act(() => { toast.dismiss(); }); vi.unstubAllGlobals(); });

const needsGit = (what: string) => Object.assign(new Error(`${what} needs Git for Windows: https://gitforwindows.org`), { status: 409, code: 'machine_needs' });
const refuse = (err: Error = needsGit('the local terminal')): void => { act(() => runRefusalToast(err)); };
const TITLE = 'the local terminal needs Git for Windows';
const site = () => screen.getByRole('button', { name: 'gitforwindows.org' });

function show(reply: Reply | Promise<Reply>, hasSettings = true) {
  const served = serve({ 'GET /machines': reply });
  render(hasSettings ? <OpenSettingsContext.Provider value={openSettings}><Toaster /></OpenSettingsContext.Provider> : <Toaster />);
  return served;
}
const gone = (title: string) => waitFor(() => expect(screen.queryByText(title)).not.toBeInTheDocument());

test.each([
  ['workspaces', false], ['execution', true],
] as const)('the second button opens Settings › %s with wsl %s, and closes the toast', async (section, wsl) => {
  show({ body: answerOf([LOCAL], { wsl }) });
  refuse();
  expect(await screen.findByText(TITLE)).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: `install in settings › ${section}` }));
  expect(openSettings).toHaveBeenCalledWith({ section });
  await gone(TITLE);
});

test('the site\'s button opens it and closes the toast', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  show({ body: answerOf([LOCAL], { wsl: false }) });
  refuse();
  await screen.findByText(TITLE);
  fireEvent.click(site());
  expect(open).toHaveBeenCalledWith('https://gitforwindows.org', '_blank', 'noreferrer');
  await gone(TITLE);
  open.mockRestore();
});

test('before the answer and after a failed one only the site is there', async () => {
  let settle: (reply: Reply) => void = () => undefined;
  const { asked } = show(new Promise<Reply>((resolve) => { settle = resolve; }));
  refuse();
  await screen.findByText(TITLE);
  await waitFor(() => expect(asked).toContain('GET /machines'));
  expect(screen.queryByRole('button', { name: /settings/ })).not.toBeInTheDocument();
  await act(async () => { settle({ status: 500, body: { error: 'x' } }); });
  expect(site()).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /settings/ })).not.toBeInTheDocument();
});

test('a window with no Settings has the site alone, and reads nothing', async () => {
  const { asked } = show({ body: answerOf([LOCAL], { wsl: false }) }, false);
  refuse();
  await screen.findByText(TITLE);
  expect(site()).toBeInTheDocument();
  expect(asked).toEqual([]);
});

test('another refusal takes the first one\'s place, and its X, named in the Hive\'s language, closes it', async () => {
  setLanguage('pt');
  show({ body: answerOf([LOCAL], { wsl: false }) });
  refuse();
  await screen.findByText(TITLE);
  refuse(needsGit('hive'));
  expect(await screen.findByText('hive needs Git for Windows')).toBeInTheDocument();
  expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
  await gone('hive needs Git for Windows');
});

test('any other error is the usual toast, with its report action', async () => {
  show({ body: {} });
  refuse(new Error('boom'));
  expect(await screen.findByText('boom')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'report…' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'gitforwindows.org' })).not.toBeInTheDocument();
});
