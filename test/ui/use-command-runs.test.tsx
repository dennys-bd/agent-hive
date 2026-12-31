import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useCommandRuns } from '@/hooks/use-command-runs';
import { type ConsoleChannels, ConsoleChannelsContext } from '@/hooks/use-console';
import type { ChannelEntry } from '../../src/console';
import { commandRun, settle } from './monitor-panel-harness';

// The runs the monitor's panels read (#973)
const TEST: ChannelEntry = { id: 'command:hive:hive test', kind: 'command', label: 'hive · hive test', status: 'failed' };
const LINE: ChannelEntry = { id: 'line:hive', kind: 'command', label: 'hive · >_', status: 'done' };
const nothing = (): void => undefined;
const CLOSED: ConsoleChannels = { channels: [LINE, TEST], stamp: '|0', isOpen: false, tab: 'console', select: nothing, refresh: nothing, show: nothing, open: nothing, close: nothing };

let channels: ConsoleChannels | undefined;
let answers: ((status: number, body: unknown) => Promise<void>)[];
beforeEach(() => {
  channels = CLOSED;
  answers = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
    answers.push((status, body) => act(async () => resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))));
  })));
});
afterEach(() => vi.unstubAllGlobals());

const wrapper = ({ children }: { children: ReactNode }) => <ConsoleChannelsContext.Provider value={channels}>{children}</ConsoleChannelsContext.Provider>;
function mount() {
  const view = renderHook(() => useCommandRuns(), { wrapper });
  const change = (over: Partial<ConsoleChannels>): void => {
    channels = { ...CLOSED, ...channels, ...over };
    view.rerender();
  };
  const ids = (): string[] => view.result.current.runs.map((run) => run.ptyId);
  const seen = (): string[] => [...view.result.current.seen];
  return { change, ids, seen };
}
const failure = commandRun({ state: 'failed', endedAt: '2026-12-31T10:00:05.000Z', exitCode: 1 });

test('the runs are read on mount and again on each new stamp; an entry of another shape is dropped (#973)', async () => {
  const { change, ids } = mount();
  expect(vi.mocked(fetch).mock.calls).toEqual([['/command-runs']]);
  const nameless = { ...commandRun({ ptyId: 'R3' }), name: undefined };
  await answers[0](200, [commandRun(), null, { ptyId: 'R2' }, nameless, { ...commandRun({ ptyId: 'R4' }), state: 'lost' }]);
  expect(ids()).toEqual(['R1']);
  change({ isOpen: true });
  expect(fetch).toHaveBeenCalledTimes(1); // the drawer is no reason to read
  change({ stamp: '|1' });
  await answers[1](200, []);
  expect(ids()).toEqual([]);
});

test('a late answer never replaces a newer one, and a failed read keeps the list (#973)', async () => {
  const { change, ids } = mount();
  change({ stamp: '|1' });
  await answers[1](200, [commandRun({ ptyId: 'R2' })]);
  await answers[0](200, [commandRun()]);
  expect(ids()).toEqual(['R2']);
  change({ stamp: '|2' });
  await answers[2](500, { error: 'x' });
  expect(ids()).toEqual(['R2']);
});

test('a failure is seen when the open drawer shows its channel on the console tab, picked or by itself, and never while closed (#973)', async () => {
  const { change, seen } = mount();
  await answers[0](200, [failure]);
  change({ selection: { channel: TEST.id, ptyId: 'R1' } });
  expect(seen()).toEqual([]);
  change({ isOpen: true, tab: 'problems' });
  expect(seen()).toEqual([]);
  change({ tab: 'console', selection: undefined }); // the newest channel, the line's
  expect(seen()).toEqual([]);
  change({ channels: [TEST, LINE] });
  expect(seen()).toEqual(['R1']);
  change({ isOpen: false });
  expect(seen()).toEqual(['R1']);
});

test('a run still going is not seen before it fails, and a pty no longer listed leaves the seen ones (#973)', async () => {
  const { change, seen } = mount();
  await answers[0](200, [commandRun(), { ...failure, ptyId: 'R2' }]);
  change({ isOpen: true, selection: { channel: TEST.id } });
  expect(seen()).toEqual(['R2']);
  change({ isOpen: false, stamp: '|1' });
  await answers[1](200, [failure]);
  expect(seen()).toEqual([]);
});

test('outside a Dashboard there is nothing to follow, and nothing is read (#973)', async () => {
  channels = undefined;
  const { ids } = mount();
  await settle();
  await waitFor(() => expect(ids()).toEqual([]));
  expect(fetch).not.toHaveBeenCalled();
});
