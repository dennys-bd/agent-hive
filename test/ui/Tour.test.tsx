import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Tour } from '@/components/tour/Tour';
import type { DevTools } from '@/hooks/use-dev-tools';
import type { Telemetry } from '@/hooks/use-telemetry';
import { setLanguage, t } from '@/i18n';
import { readView, resetViewState } from '@/lib/view-state';
import { jsonResponse } from '../fakes';
import { reached } from '@/components/tour/tour-steps';
import type { SettingsInfo, TelemetryStatus } from '../../src/types';
import { FIRST_TOUR_STEPS, NEW_TOUR, TOUR_STEPS, type TourStep } from '../../src/view-state';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const NONE = { workspaces: 0, sources: 0, flows: 0, firstStage: 'Spec', startedTasks: 0, isActivityOpen: false };
const ALL_DONE = { workspaces: 1, sources: 1, flows: 1, firstStage: 'Spec', startedTasks: 1, isActivityOpen: true };
const DONE = { seen: TOUR_STEPS, done: true };
// The stored progress of a tour that is on `step`
const at = (step: TourStep) => reached(NEW_TOUR, step);
const APP = { id: 'com.agenthive.app', name: 'Agent Hive', isHive: true };
const devToolsOf = (known: DevTools['known']): DevTools => ({ info: known, known, refresh: async () => undefined });
const OFF = devToolsOf({ supported: false });
const MISSING = devToolsOf({ supported: true, status: 'notAllowed', app: APP, losses: 0 });
const telemetryOf = (status?: TelemetryStatus, choose = vi.fn(async () => undefined), isUnsaved = false): Telemetry => ({ isUnsaved, info: status && { status, stored: 0 }, refresh: async () => undefined, choose, erase: async () => undefined });
const BLOCKED = telemetryOf({ state: 'disabled', reason: 'no_key' }); // the tour without its question (#761)
const AGENTS = [{ agent: 'claude' as const, available: true, version: '2.1.0' }];
const INFO: SettingsInfo = { configured: false, home: '/home', language: 'en', tools: [], agents: AGENTS };
const card = (n: number, total = 7) => screen.queryByRole('dialog', { name: t('tour.step', { n, total }) });
const tour = (facts = NONE, devTools = OFF, telemetry = BLOCKED) => <Tour info={INFO} facts={facts} devTools={devTools} telemetry={telemetry} agents={AGENTS} tools={[]} onChecked={vi.fn(async () => undefined)} />;

beforeEach(() => {
  setLanguage('en');
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ machines: [{ id: 'local', status: 'ready', used: false, lacks: [] }] }))); // #1343: the tools step reads the machines
});
afterEach(() => { vi.unstubAllGlobals(); resetViewState(); });

test('on the progress a new home\'s boot writes, the tour opens on the tools step, 1 of 7, with the tools list (#657)', () => {
  resetViewState({ tour: at('tools') });
  render(tour());
  expect(card(1)).toHaveTextContent(t('tour.tools.title'));
  expect(screen.getByRole('list', { name: t('tour.tools.title') })).toBeInTheDocument();
});

test('with tour unset (a home that had its own file) or done the tour does not show (#657)', () => {
  resetViewState();
  const { unmount } = render(tour());
  expect(screen.queryByRole('dialog')).toBeNull();
  unmount();
  resetViewState({ tour: { seen: FIRST_TOUR_STEPS, done: true } });
  render(tour());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('skip tour sets it done and closes it (#657)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('flow') });
  render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.skip') }));
  expect([readView('tour'), screen.queryByRole('dialog')]).toEqual([DONE, null]);
});

test('next moves the tools step on; the workspace step moves on by itself once a workspace exists, and writes where it is (#657)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('tools') });
  const { rerender } = render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.next') }));
  expect(card(2)).toHaveTextContent(t('tour.workspace.title'));
  expect(screen.queryByRole('button', { name: t('tour.next') })).toBeNull();
  rerender(tour({ ...NONE, workspaces: 1 }));
  await waitFor(() => expect(readView('tour')).toEqual(at('source')));
  expect(card(3)).toHaveTextContent(t('tour.source.title'));
});

test('the activity step moves on to automation once its activity is open (#657)', async () => {
  resetViewState({ tour: at('activity') });
  const { rerender } = render(tour({ ...NONE, workspaces: 1, startedTasks: 1 }));
  expect(card(6)).toHaveTextContent(t('tour.activity.title'));
  rerender(tour({ ...NONE, workspaces: 1, startedTasks: 1, isActivityOpen: true }));
  await waitFor(() => expect(readView('tour')).toEqual(at('automation')));
  expect(card(7)).toHaveTextContent(t('tour.automation.title'));
});

test('the last step finishes the tour, and leave on yellow ends it too (#657)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('automation') });
  const { unmount } = render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.done') }));
  expect(readView('tour')).toEqual(DONE);
  unmount();
  resetViewState({ tour: at('automation') });
  render(tour());
  await user.click(screen.getByRole('button', { name: t('tour.automation.keep') }));
  expect(readView('tour')).toEqual(DONE);
});

test('a step whose control is on screen sits beside it; one whose control is not docks at the bottom right (#657)', async () => {
  resetViewState({ tour: at('flow') });
  const { unmount } = render(<><div data-tour="flow" />{tour()}</>);
  await waitFor(() => expect(card(4)?.style.left).not.toBe(''));
  unmount();
  resetViewState({ tour: at('flow') });
  const docked = render(tour());
  expect([card(4)?.style.left, card(4)?.style.right]).toEqual(['', '24px']);
  docked.unmount();
  // #368: in a view that is not on screen the control is in the DOM and hidden
  render(<><div data-tour="flow" ref={(el) => { if (el) el.checkVisibility = () => false; }} />{tour()}</>);
  expect(card(4)?.style.right).toBe('24px');
});

test('nothing shows before the first answer about the permission, so the count never changes under the user (#937)', () => {
  resetViewState({ tour: NEW_TOUR });
  const { rerender } = render(tour(NONE, devToolsOf(undefined)));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(tour(NONE, MISSING));
  expect(card(1, 8)).toBeInTheDocument();
});

test('with the permission missing the second of eight steps is its card, which stays when the switch goes on and leaves by next (#937)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: NEW_TOUR });
  const { rerender } = render(tour(NONE, MISSING));
  await user.click(screen.getByRole('button', { name: t('tour.next') }));
  expect(screen.getByRole('dialog', { name: t('devTools.title') })).toHaveTextContent(t('tour.step', { n: 2, total: 8 }));
  rerender(tour(NONE, devToolsOf({ supported: true, status: 'reopen', app: APP, losses: 0 })));
  expect(screen.getByRole('dialog', { name: t('devTools.reopen.title', { app: 'Agent Hive' }) })).toHaveTextContent(t('tour.step', { n: 2, total: 8 }));
  await user.click(screen.getByRole('button', { name: t('tour.next') }));
  expect(card(3, 8)).toHaveTextContent(t('tour.workspace.title'));
});

test('a home whose tour was done sees only the step added later, as new in the tour, and never again once closed (#937)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: { done: true } });
  const { unmount } = render(tour(NONE, MISSING));
  expect(screen.getByRole('dialog', { name: t('devTools.title') })).toHaveTextContent(t('tour.new'));
  expect(screen.queryByRole('button', { name: t('tour.skip') })).toBeNull();
  await user.click(screen.getByRole('button', { name: t('tour.new.done') }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(readView('tour')).toEqual({ seen: TOUR_STEPS.filter((step) => step !== 'telemetry'), done: true });
  unmount();
  render(tour(NONE, MISSING));
  expect(screen.queryByRole('dialog')).toBeNull();
});

// App's side of a replay: it holds the step
function Replay({ devTools = OFF, telemetry = BLOCKED, from = 'tools' }: { devTools?: DevTools; telemetry?: Telemetry; from?: TourStep }) {
  const [step, setStep] = useState<TourStep | undefined>(from);
  return <Tour info={INFO} facts={ALL_DONE} devTools={devTools} telemetry={telemetry} agents={AGENTS} tools={[]} onChecked={vi.fn(async () => undefined)} replay={step} onReplay={setStep} />;
}

test('a replay walks every step by its own button, whatever already happened, centred when the control is not there, and ends done (#937)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: DONE });
  render(<Replay />);
  for (let n = 1; n <= 6; n += 1) {
    expect(card(n)?.style.left).toBe('50%');
    await user.click(screen.getByRole('button', { name: t('tour.next') }));
  }
  expect(card(7)).toHaveTextContent(t('tour.automation.title'));
  expect(screen.getByRole('button', { name: t('tour.automation.keep') })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t('tour.done') }));
  expect([screen.queryByRole('dialog'), readView('tour')]).toEqual([null, DONE]);
});

test('a replay skipped in the middle of a first tour ends that tour too (#937)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('source') });
  render(<Replay devTools={MISSING} />);
  expect(card(1, 8)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t('tour.skip') }));
  expect([screen.queryByRole('dialog'), readView('tour')]).toEqual([null, DONE]);
});

test('the first task\'s card names the flow\'s first stage, and with no source it is centred, since there is no task to start (#368)', () => {
  resetViewState({ tour: at('start') });
  const { rerender } = render(tour({ ...NONE, workspaces: 1, firstStage: 'Dev' }));
  expect(card(5)).toHaveTextContent(t('tour.start.text', { stage: 'Dev' }));
  expect(card(5)?.style.left).toBe('50%');
  rerender(tour({ ...NONE, workspaces: 1, sources: 1 }));
  expect(card(5)?.style.right).toBe('24px');
});

test('the telemetry question shows centred with two equal answers and no next, and the tour waits for its status (#761)', () => {
  resetViewState({ tour: at('telemetry') });
  const { rerender } = render(tour(NONE, OFF, telemetryOf(undefined)));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(tour(NONE, OFF, telemetryOf({ state: 'pending' })));
  expect(card(7, 8)).toHaveTextContent(t('telemetry.never.list'));
  expect(card(7, 8)?.style.left).toBe('50%');
  const answers = screen.getByRole('group', { name: t('tour.telemetry.title') });
  const [no, yes] = within(answers).getAllByRole('button');
  expect([no?.textContent, yes?.textContent, no?.className === yes?.className]).toEqual([t('tour.telemetry.no'), t('tour.telemetry.yes'), true]);
  expect(screen.queryByRole('button', { name: t('tour.next') })).toBeNull();
});

test('an answer that did not save keeps the question with the error; once saved the tour moves on (#761)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('telemetry') });
  const choose = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('500'));
  const { rerender } = render(tour(NONE, OFF, telemetryOf({ state: 'pending' }, choose)));
  await user.click(screen.getByRole('button', { name: t('tour.telemetry.yes') }));
  expect(await screen.findByRole('alert')).toHaveTextContent(t('tour.telemetry.failed'));
  expect(card(7, 8)).toBeInTheDocument();
  // a no stops the sending even when it was not saved, so the daemon answers off: the question stays until it is kept
  choose.mockRejectedValueOnce(new Error('500'));
  rerender(tour(NONE, OFF, telemetryOf({ state: 'disabled', reason: 'user_opt_out' }, choose, true)));
  await user.click(screen.getByRole('button', { name: t('tour.telemetry.no') }));
  expect(await screen.findByRole('alert')).toHaveTextContent(t('tour.telemetry.failed'));
  expect(card(7, 8)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t('tour.telemetry.no') }));
  expect(choose.mock.calls).toEqual([[true], [false], [false]]);
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(tour(NONE, OFF, telemetryOf({ state: 'disabled', reason: 'user_opt_out' }, choose)));
  await waitFor(() => expect(readView('tour')).toEqual(at('automation')));
  expect(card(8, 8)).toHaveTextContent(t('tour.automation.title'));
});

test('skipping the tour on the question answers nothing (#761)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('telemetry') });
  const choose = vi.fn(async () => undefined);
  render(tour(NONE, OFF, telemetryOf({ state: 'pending' }, choose)));
  await user.click(screen.getByRole('button', { name: t('tour.skip') }));
  expect([readView('tour'), choose.mock.calls.length]).toEqual([DONE, 0]);
});

test('a replay marks the saved answer, saves another at once and stays until next (#761)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: DONE });
  const choose = vi.fn(async () => undefined);
  const { unmount } = render(<Replay from="telemetry" telemetry={telemetryOf({ state: 'enabled' }, choose)} />);
  expect(screen.getByRole('radio', { name: t('tour.telemetry.yes') })).toBeChecked();
  await user.click(screen.getByRole('radio', { name: t('tour.telemetry.no') }));
  expect(choose).toHaveBeenCalledWith(false);
  expect(card(7, 8)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: t('tour.next') }));
  expect(card(8, 8)).toHaveTextContent(t('tour.automation.title'));
  unmount();
  render(<Replay from="telemetry" telemetry={telemetryOf({ state: 'pending' })} />);
  for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
});

test('an answer being saved keeps the focus where it is and takes no second one (#761)', async () => {
  const user = userEvent.setup();
  resetViewState({ tour: at('telemetry') });
  const choose = vi.fn(() => new Promise<undefined>(() => undefined)); // never ends
  render(tour(NONE, OFF, telemetryOf({ state: 'pending' }, choose)));
  const yes = screen.getByRole('button', { name: t('tour.telemetry.yes') });
  await user.click(yes);
  expect(yes).toBeEnabled(); // a disabled control drops the focus
  expect(yes).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('button', { name: t('tour.telemetry.no') }));
  expect(choose).toHaveBeenCalledTimes(1);
});
