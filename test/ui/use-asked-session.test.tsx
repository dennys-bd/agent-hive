import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useAskedSession } from '@/hooks/use-asked-session';
import type { Activity } from '@/lib/activities';
import { askForSession, clearAskedSession } from '@/lib/open-workspace';
import { localPairOf } from '../fixtures/work';
import { serve } from './machines-fixtures';
import { SESSION_ID } from './proposal-kit';

// A session asked for from Settings or a toast (#1410) opens on the dashboard under it
const TARGET = { activityId: 'local:hive', runId: 'r1', sessionId: SESSION_ID };
const OPEN = `POST /activities/local%3Ahive/sessions/${SESSION_ID}/open`;
const local = (runs: object[] = []): Activity => ({ kind: 'local', ...localPairOf('hive'), workspace: 'hive', runs, sessions: [], kept: [] }) as unknown as Activity;
const watch = (list: Activity[]) => {
  const [open, openRun] = [vi.fn(), vi.fn()];
  const view = renderHook(() => useAskedSession(list, open, openRun));
  return { open, openRun, ...view };
};
afterEach(() => { act(() => clearAskedSession()); vi.unstubAllGlobals(); });

test('a live session opens its run\'s tab, once (#1410)', () => {
  const { open, openRun, rerender } = watch([local([{ ptyId: 'r1' }])]);
  act(() => askForSession(TARGET));
  rerender();
  expect(openRun.mock.calls).toEqual([['local/hive', 'r1']]);
  expect(open).not.toHaveBeenCalled();
});

test('a session resumed in another run opens that one, and a captured one its terminal (#1410)', () => {
  const { openRun } = watch([local([{ ptyId: 'r2', terminalId: 't1', identity: { agent: 'claude', id: SESSION_ID } }])]);
  act(() => askForSession(TARGET));
  expect(openRun.mock.calls).toEqual([['local/hive', 't1']]);
});

test('a live session in a detached window brings that window forward, and opens no second tab (#1410)', async () => {
  const focusTab = vi.fn(async () => true);
  vi.stubGlobal('hive', { focusTab });
  const { openRun } = watch([local([{ ptyId: 'r1' }])]);
  await act(async () => { askForSession(TARGET); });
  expect(focusTab.mock.calls).toEqual([['local/hive', 'r1']]);
  expect(openRun).not.toHaveBeenCalled();
});

test('an ended session is resumed, then its new run opens (#1410)', async () => {
  const { asked } = serve({ [OPEN]: { body: { ok: true, ptyId: 'r3' } } });
  const { open, openRun } = watch([local()]);
  act(() => askForSession(TARGET));
  expect(open.mock.calls).toEqual([['local/hive']]);
  await waitFor(() => expect(openRun.mock.calls).toEqual([['local/hive', 'r3']]));
  expect(asked).toEqual([OPEN]);
});

test('with nothing to resume only the activity opens, and a gone activity opens nothing, then or later (#1410)', () => {
  const { asked } = serve({});
  const { open } = watch([local()]);
  act(() => askForSession({ activityId: 'local:hive', runId: 'r1' }));
  expect([open.mock.calls, asked]).toEqual([[['local/hive']], []]);
  act(() => askForSession({ ...TARGET, activityId: 'local:gone' }));
  const later = watch([local()]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(later.open).not.toHaveBeenCalled();
});
