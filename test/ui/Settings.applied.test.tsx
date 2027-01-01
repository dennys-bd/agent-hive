import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { useAppliedSettings } from '@/hooks/use-applied-settings';
import { setLanguage, t } from '@/i18n';
import { emitProposalEvent, resetProposals } from '@/lib/proposals';
import { draftFrom } from '@/lib/settings-form';
import { toast } from '@/lib/toast';
import { VARIABLES_CHANGED } from '@/lib/workspace-values';
import { type Answers, later, serve } from './machines-fixtures';
import { infoWith, ws } from './settings-info-fixture';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(() => 'failed'), success: vi.fn(), dismiss: vi.fn() }) }));

// The open form and a proposal applied in another window (#1411)
const INFO = infoWith([ws('hive', 'local')]);
const APPLIED = infoWith([Object.assign(ws('hive', 'local'), { setup: 'RUN pnpm install' })]);
const save = (): HTMLElement => screen.getByRole('button', { name: t('settings.save') });
const nameField = (): HTMLElement => screen.getByLabelText(`${t('settings.workspaces.name')} 1`);
const rowSent = (asked: string[], bodies: unknown[]): unknown => (bodies[asked.indexOf('POST /settings')] as { workspaces: unknown[] }).workspaces[0];

beforeEach(() => { setLanguage('en'); });
afterEach(() => { resetProposals(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('what another window applied joins the form beside an edit, and the next save sends both (#1411)', async () => {
  const user = userEvent.setup();
  const read = later();
  const { asked, bodies } = serve({ 'GET /settings': read.reply, 'POST /settings': { body: { ok: true } } });
  const onChanged = vi.fn();
  window.addEventListener(VARIABLES_CHANGED, onChanged);
  render(<Settings info={INFO} onSaved={vi.fn()} />);
  await user.type(nameField(), '2');
  expect(save()).toBeEnabled();
  act(() => emitProposalEvent('hive'));
  expect(save()).toBeDisabled(); // the draft may still hold what the apply replaced
  await act(async () => { read.send({ body: APPLIED }); });
  await waitFor(() => expect(save()).toBeEnabled());
  expect(nameField()).toHaveValue('hive2');
  expect(onChanged).toHaveBeenCalledTimes(1);
  window.removeEventListener(VARIABLES_CHANGED, onChanged);
  await user.click(save());
  await waitFor(() => expect(asked).toContain('POST /settings'));
  expect(rowSent(asked, bodies)).toMatchObject({ name: 'hive2', setup: 'RUN pnpm install' });
});

test('with nothing edited, what was applied shows as no change (#1411)', async () => {
  const { asked } = serve({ 'GET /settings': { body: APPLIED } });
  render(<Settings info={INFO} onSaved={vi.fn()} />);
  await act(async () => emitProposalEvent('hive'));
  await waitFor(() => expect(asked).toContain('GET /api/variables')); // sent once the settings landed
  expect(save()).toBeDisabled();
  expect(screen.queryByText(/unsaved/)).not.toBeInTheDocument();
});

test('a failed read keeps the save held until trying again reads it (#1411)', async () => {
  const user = userEvent.setup();
  const answers: Answers = { 'GET /settings': { status: 500, body: { error: 'boom' } } };
  serve(answers);
  render(<Settings info={INFO} onSaved={vi.fn()} />);
  await user.type(nameField(), '2');
  act(() => emitProposalEvent('hive'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('boom', expect.anything()));
  expect(save()).toBeDisabled();
  answers['GET /settings'] = { body: APPLIED };
  const shown = vi.mocked(toast.error).mock.calls[0]?.[1] as unknown as { action: { onClick(): void } } | undefined;
  act(() => { shown?.action.onClick(); });
  await waitFor(() => expect(save()).toBeEnabled());
});

test('only the latest read lands, and a newer one puts the failed one\'s toast away (#1411)', async () => {
  const older = later();
  const answers: Answers = { 'GET /settings': older.reply, 'POST /settings': { body: { ok: true } } };
  const { asked, bodies } = serve(answers);
  const user = userEvent.setup();
  render(<Settings info={INFO} onSaved={vi.fn()} />);
  await user.type(nameField(), '2');
  act(() => emitProposalEvent('hive'));
  answers['GET /settings'] = { status: 500, body: { error: 'boom' } };
  act(() => emitProposalEvent('hive'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  answers['GET /settings'] = { body: APPLIED };
  act(() => emitProposalEvent('hive'));
  expect(toast.dismiss).toHaveBeenCalledWith('failed');
  await waitFor(() => expect(save()).toBeEnabled());
  await act(async () => { older.send({ body: INFO }); });
  await user.click(save());
  await waitFor(() => expect(asked).toContain('POST /settings'));
  expect(rowSent(asked, bodies)).toMatchObject({ setup: 'RUN pnpm install' });
});

test('leaving Settings puts the toast of a failed read away (#1411)', async () => {
  serve({ 'GET /settings': { status: 500, body: { error: 'boom' } } });
  const { unmount } = render(<Settings info={INFO} onSaved={vi.fn()} />);
  act(() => emitProposalEvent('hive'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  unmount();
  expect(toast.dismiss).toHaveBeenCalledWith('failed');
});

test('an answer between a page\'s first render and its effects still frees its save, once read (#1411)', async () => {
  const { asked } = serve({ 'GET /settings': { body: APPLIED } });
  const form = { saved: draftFrom(INFO), draft: draftFrom(INFO) };
  const reload = async (): Promise<void> => {};
  const open = () => useAppliedSettings(form, () => {}, reload);
  const sender = renderHook(open);
  act(() => { sender.result.current.begin(); });
  const { settle } = sender.result.current;
  sender.unmount();
  const late = renderHook(() => {
    useLayoutEffect(() => settle(false), []); // before the effect that starts listening
    return open();
  });
  expect(late.result.current.isApplying).toBe(false);
  await waitFor(() => expect(late.result.current.isWaiting).toBe(false));
  expect(asked).toContain('GET /settings');
});
