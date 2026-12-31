import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import type { TabRequest } from '@/hooks/use-activity';
import { useCenterLayouts } from '@/hooks/use-center-layouts';
import type { Activity } from '@/lib/activities';
import { type CenterLayout, groupsOf } from '@/lib/center-layout';
import { resetViewState } from '@/lib/view-state';
import { runOf, S1, taskOf } from './monitor-panel-harness';

// Which run a request opens (#968): a sleeping one's tab at once, a start's only once its stage run is live
beforeEach(() => resetViewState({}));

const shownRun = (layout?: CenterLayout): string | undefined => {
  const group = layout === undefined ? undefined : groupsOf(layout.root)[0];
  const tab = group?.tabs[group.active];
  return tab?.kind === 'run' ? tab.ptyId : undefined;
};
const mount = (activity: Activity, request: TabRequest) =>
  renderHook(({ shown }: { shown: Activity }) => useCenterLayouts([shown], shown, request), { initialProps: { shown: activity } });

test('a request for a sleeping run opens its tab, not the live run\'s (#968)', () => {
  const activity = taskOf('I1', { runs: [runOf('W2')], slept: [{ run: runOf('W1'), sessionId: S1 }] });
  const { result } = mount(activity, { tab: { kind: 'run', ptyId: 'W1' } });
  expect(shownRun(result.current.layout)).toBe('W1');
});

test('a start\'s request, which names no tab, leaves a sleeping stage run alone and waits for the live one (#968)', () => {
  const asleep = { run: runOf('W1', { kind: 'stage' }), sessionId: S1 };
  const { result, rerender } = mount(taskOf('I1', { runs: [runOf('W2')], slept: [asleep] }), {});
  expect(shownRun(result.current.layout)).toBe('W2');
  rerender({ shown: taskOf('I1', { runs: [runOf('W2'), runOf('W3', { kind: 'stage' })], slept: [asleep] }) });
  expect(shownRun(result.current.layout)).toBe('W3');
});
