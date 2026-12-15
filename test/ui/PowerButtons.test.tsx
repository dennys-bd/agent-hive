import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PowerButtons } from '@/components/footer/PowerButtons';
import { setLanguage, t } from '@/i18n';
import { NO_OPEN_WORK } from '../../src/open-work';
import type { OpenWork } from '../../src/types';

const WORK: OpenWork = {
  groups: [{ title: '#12 Fix login', items: [{ kind: 'stage', name: 'Dev' }, { kind: 'session' }] }, { title: 'hive', items: [{ kind: 'session' }] }],
  experiments: ['Skills'],
};
const lines = (dialog: HTMLElement): (string | null)[] => within(dialog).queryAllByRole('listitem').map((li) => li.textContent);

const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
const posted = (path: string, body: unknown) => waitFor(() => expect(fetchMock).toHaveBeenCalledWith(path, expect.objectContaining({ body: JSON.stringify(body) })));

beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

test('off: two icon-only buttons, coffee then power, muted, titled with what they would do (#226)', () => {
  render(<PowerButtons keepAwake={false} armed={false} signal="green" work={NO_OPEN_WORK} />);
  const [awake, shutdown] = screen.getAllByRole('button');
  expect(awake).toHaveAccessibleName('manter ligado: sem hibernar e sem desligar a tela');
  expect(shutdown).toHaveAccessibleName('desligar o computador quando todas as sessões terminarem');
  expect(awake).toHaveAttribute('title', t('power.keepAwake.off'));
  expect(shutdown).toHaveAttribute('title', t('power.shutdown.off'));
  for (const button of [awake, shutdown]) {
    expect(button.textContent).toBe('');
    expect(button).toHaveClass('text-muted-foreground');
  }
});

test('on: keep awake in working and shutdown in waiting, each over 16% of its colour, titled with what a click does (#226, #1201)', () => {
  render(<PowerButtons keepAwake armed signal="green" work={NO_OPEN_WORK} />);
  const awake = screen.getByRole('button', { name: 'mantendo ligado: sem hibernar e sem desligar a tela · clique para desligar' });
  const shutdown = screen.getByRole('button', { name: 'desligando quando o trabalho terminar · clique para ver o que falta' });
  expect(awake).toHaveAttribute('title', t('power.keepAwake.on'));
  expect(shutdown).toHaveAttribute('title', t('power.shutdown.on'));
  expect(awake).toHaveClass('border-working', 'bg-working/16', 'text-working');
  expect(shutdown).toHaveClass('border-waiting', 'bg-waiting/16', 'text-waiting');
});

test('keep awake toggles with one click and no confirm, both ways (#226)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<PowerButtons keepAwake={false} armed={false} signal="green" work={NO_OPEN_WORK} />);
  await user.click(screen.getByRole('button', { name: t('power.keepAwake.off') }));
  await posted('/keep-awake', { on: true });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  rerender(<PowerButtons keepAwake armed={false} signal="green" work={NO_OPEN_WORK} />);
  await user.click(screen.getByRole('button', { name: t('power.keepAwake.on') }));
  await posted('/keep-awake', { on: false });
});

test('before arming, the dialog shows the signal\'s pill, asks, and lists the work by activity, then the experiments; its action arms (#75, #1201)', async () => {
  const user = userEvent.setup();
  render(<PowerButtons keepAwake={false} armed={false} signal="yellow" work={WORK} />);
  await user.click(screen.getByRole('button', { name: t('power.shutdown.off') }));
  expect(fetchMock).not.toHaveBeenCalled();
  const dialog = await screen.findByRole('alertdialog', { name: 'Desligar ao terminar' });
  const pill = within(dialog).getByText('yellow', { selector: '[data-signal]' });
  expect(pill).toHaveAttribute('data-signal', 'yellow');
  expect(pill).toHaveClass('signal-pill', 'rounded-full', 'px-2', 'text-xs', 'font-medium', 'leading-[18px]');
  expect(dialog).toHaveTextContent('desligar o computador quando este trabalho terminar?');
  expect(lines(dialog)).toEqual(['#12 Fix loginetapa Dev, 1 sessão livre', 'hive1 sessão livre', 'Experimento: Skills']);
  expect(dialog).not.toHaveTextContent('workers');
  await user.click(within(dialog).getByRole('button', { name: 'desligar ao terminar' }));
  await posted('/shutdown', { armed: true });
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
});

test('with nothing holding it the dialog says the computer shuts down now, and lists nothing (#1201)', async () => {
  const user = userEvent.setup();
  render(<PowerButtons keepAwake={false} armed={false} signal="green" work={NO_OPEN_WORK} />);
  await user.click(screen.getByRole('button', { name: t('power.shutdown.off') }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('nada segura o desligamento: o computador desliga agora.');
  expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
});

test('armed, a click opens the live list and posts nothing; fechar leaves the shutdown on, cancelar desligamento turns it off (#1201)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<PowerButtons keepAwake={false} armed signal="green" work={WORK} />);
  const open = async (): Promise<HTMLElement> => {
    await user.click(screen.getByRole('button', { name: t('power.shutdown.on') }));
    return screen.findByRole('alertdialog');
  };
  const dialog = await open();
  expect(dialog).toHaveTextContent('o computador desliga quando este trabalho terminar.');
  expect(lines(dialog)).toHaveLength(3);
  rerender(<PowerButtons keepAwake={false} armed signal="green" work={{ groups: [WORK.groups[1]], experiments: [] }} />);
  expect(lines(dialog)).toEqual(['hive1 sessão livre']);
  await user.click(within(dialog).getByText('fechar'));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(fetchMock).not.toHaveBeenCalled();
  await user.click(within(await open()).getByRole('button', { name: 'cancelar desligamento' }));
  await posted('/shutdown', { armed: false });
});

test('a mode that changes under the open dialog closes it, so one mode\'s action never runs in the other (#1201)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<PowerButtons keepAwake={false} armed signal="green" work={WORK} />);
  await user.click(screen.getByRole('button', { name: t('power.shutdown.on') }));
  await screen.findByRole('alertdialog');
  rerender(<PowerButtons keepAwake={false} armed={false} signal="green" work={WORK} />);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(fetchMock).not.toHaveBeenCalled();
});
