import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import type { TabRequest } from '@/hooks/use-activity';
import { useCenterLayouts } from '@/hooks/use-center-layouts';
import type { Activity } from '@/lib/activities';
import { type CenterLayout, groupsOf } from '@/lib/center-layout';
import { resetViewState } from '@/lib/view-state';
import { runOf, S1, S2, taskOf } from './monitor-panel-harness';

// A request (#457) for a run that sleeps (#966)
beforeEach(() => resetViewState({}));

const SLEPT = [{ run: runOf('W1'), sessionId: S1 }, { run: runOf('W2', { kind: 'stage' }), sessionId: S2 }];
const asleep = taskOf('I1', { slept: SLEPT });
const active = (layout?: CenterLayout): unknown => {
  const group = layout === undefined ? undefined : groupsOf(layout.root)[0];
  return group?.tabs[group.active];
};
const open = (list: Activity[], request: TabRequest) =>
  renderHook((props: { list: Activity[]; request: TabRequest }) => useCenterLayouts(props.list, props.list[0], props.request), { initialProps: { list, request } });

test('a request for a sleeping run opens its tab at once (#966)', () => {
  const { result } = open([asleep], { tab: { kind: 'run', ptyId: 'W2' } });
  expect(active(result.current.layout)).toMatchObject({ kind: 'run', ptyId: 'W2' });
});

test('a start\'s request never takes a sleeping stage run: it waits for the live one (#457, #966)', () => {
  const request = {};
  const { result, rerender } = open([asleep], request);
  expect(active(result.current.layout)).toMatchObject({ kind: 'run', ptyId: 'W1' }); // the activity's own first tab
  rerender({ list: [taskOf('I1', { slept: SLEPT, runs: [runOf('W3', { kind: 'stage' })] })], request });
  expect(active(result.current.layout)).toMatchObject({ kind: 'run', ptyId: 'W3' });
});
