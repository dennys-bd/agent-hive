import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { StartFailurePage } from '@/components/StartFailurePage';
import { setLanguage } from '@/i18n';
import type { FailureCause, FailureView } from '../../src/start-failure-view';

const CONFIG: FailureCause = { kind: 'reason', reason: { kind: 'config', key: 'config.problem.absolutePath', values: { field: 'comb.workspaces[1].path' } } };
const GIT: FailureCause = { kind: 'reason', reason: { kind: 'start', key: 'start.problem.gitMissing' } };
const LINES = ['INFO  boot 0.1.0', 'ERROR no'];

function fakeBridge(first: FailureView) {
  let listener: ((view: FailureView) => void) | undefined;
  const bridge = {
    view: vi.fn(async () => first),
    retry: vi.fn(async () => undefined),
    openLog: vi.fn(async () => true),
    openConfig: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
    onChange: (callback: (view: FailureView) => void) => {
      listener = callback;
      return () => { listener = undefined; };
    },
  };
  return { bridge, change: (view: FailureView) => act(() => listener?.(view)) };
}

async function show(cause: FailureCause, lines: string[] = LINES) {
  const fake = fakeBridge({ cause, lines, isRetrying: false });
  render(<StartFailurePage bridge={fake.bridge} />);
  await screen.findByRole('alertdialog');
  return fake;
}

const said = (): string => document.getElementById('start-failure-why')?.textContent ?? '';
const logLines = (): HTMLDetailsElement | null => document.querySelector('details');

beforeEach(() => setLanguage('pt'));

test.each<[string, FailureCause, string, string]>([
  ['config', CONFIG,
    'a configuração tem um valor inválido: comb.workspaces[1].path precisa ser um caminho absoluto. corrija o hive.config.json e tente de novo.',
    'the configuration has an invalid value: comb.workspaces[1].path must be an absolute path. fix hive.config.json and try again.'],
  ['link', GIT,
    'o Hive precisa do Git for Windows no PATH: gitforwindows.org · instale e tente de novo.',
    'the Hive needs Git for Windows on PATH: gitforwindows.org · install it and try again.'],
  ['timeout', { kind: 'timeout' },
    'o Hive não respondeu em 30 segundos. ele ainda pode estar abrindo: tentar de novo espera mais 30 segundos.',
    'the Hive did not answer in 30 seconds. it may still be opening: trying again waits 30 more seconds.'],
  ['silent', { kind: 'silent' },
    'o Hive fechou antes de terminar de abrir, sem dizer por quê. as últimas linhas do log podem ajudar.',
    'the Hive closed before it finished opening, without saying why. the log\'s last lines may help.'],
  ['uncoded', { kind: 'uncoded', message: 'EACCES: {file} <b>' },
    'o Hive não iniciou por um erro inesperado: EACCES: {file} <b>',
    'the Hive did not start because of an unexpected error: EACCES: {file} <b>'],
])('says why in both languages: %s (#1321)', async (_name, cause, pt, en) => {
  await show(cause);
  expect(said()).toBe(pt);
  expect(screen.getByRole('alertdialog', { name: 'O Hive não iniciou' })).toHaveAccessibleDescription(pt);
  cleanup();
  setLanguage('en');
  await show(cause);
  expect(said()).toBe(en);
  expect(screen.getByRole('alertdialog', { name: 'The Hive did not start' })).toBeInTheDocument();
});

test('a link in the reason goes to the browser; the config\'s name opens the file, in a start\'s text too (#1321)', async () => {
  await show(GIT);
  const link = screen.getByRole('link', { name: 'gitforwindows.org' });
  expect(link).toHaveAttribute('href', 'https://gitforwindows.org');
  expect(link).toHaveAttribute('target', '_blank');
  cleanup();
  const { bridge } = await show({ kind: 'reason', reason: { kind: 'start', key: 'start.problem.configNotJson', values: { detail: 'x' } } });
  await userEvent.click(screen.getByRole('button', { name: 'hive.config.json' }));
  expect(bridge.openConfig).toHaveBeenCalledTimes(1);
});

test('the log lines start open only when nothing says why, and are not drawn with none (#1321)', async () => {
  await show({ kind: 'silent' });
  expect(logLines()?.open).toBe(true);
  expect(logLines()?.querySelector('pre')?.textContent).toBe(LINES.join('\n'));
  cleanup();
  await show({ kind: 'timeout' });
  expect(logLines()?.open).toBe(false);
  cleanup();
  await show({ kind: 'silent' }, []);
  expect(logLines()).toBeNull();
});

test('Enter tries again, a press while it does is ignored, and Esc closes from anywhere (#1321)', async () => {
  const { bridge, change } = await show(CONFIG);
  await waitFor(() => expect(screen.getByRole('button', { name: 'tentar de novo' })).toHaveFocus());
  await userEvent.keyboard('{Enter}');
  expect(bridge.retry).toHaveBeenCalledTimes(1);

  change({ cause: CONFIG, lines: LINES, isRetrying: true });
  const retry = screen.getByRole('button', { name: 'iniciando…' });
  expect(retry).toHaveFocus();
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Enter}');
  expect(bridge.retry).toHaveBeenCalledTimes(1);

  change({ cause: { kind: 'timeout' }, lines: [], isRetrying: false });
  expect(said()).toMatch(/^o Hive não respondeu/);
  screen.getByRole('button', { name: 'abrir o log' }).focus();
  await userEvent.keyboard('{Escape}');
  expect(bridge.close).toHaveBeenCalledTimes(1);
});

test('a log or a config that does not open says so (#1321)', async () => {
  const { bridge } = await show(CONFIG);
  bridge.openLog.mockResolvedValueOnce(false);
  bridge.openConfig.mockResolvedValueOnce(false);
  await userEvent.click(screen.getByRole('button', { name: 'abrir o log' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('o log não abriu.');
  await userEvent.click(screen.getByRole('button', { name: 'hive.config.json' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('o hive.config.json não abriu.'));
  await userEvent.click(screen.getByRole('button', { name: 'abrir o log' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
