import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useHiveState } from '@/hooks/use-hive-state';
import { onConsoleChange } from '@/lib/console-events';
import { onEditorInstall } from '@/lib/editor-install-events';
import { onMachineInstall, onMachines } from '@/lib/machine-events';
import { onProposalEvent } from '@/lib/proposals';
import { onPrReviewEvent, onReadModelEvent, onReviewEvent, taskReview } from '@/lib/review-events';
import { onTreeEvent } from '@/lib/tree-events';

class FakeSource {
  static last: FakeSource | undefined;
  listeners: Record<string, (event: MessageEvent) => void> = {};
  onopen = null; onmessage = null; onerror = null;
  constructor() { FakeSource.last = this; }
  addEventListener(type: string, listener: (event: MessageEvent) => void): void { this.listeners[type] = listener; }
  close(): void {}
}
afterEach(() => vi.unstubAllGlobals());

test('a named review event reaches the review listeners with its task, never the State (#591)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onReviewEvent(heard);
  const { result } = renderHook(() => useHiveState());
  FakeSource.last?.listeners.review?.(new MessageEvent('review', { data: '{"type":"review","taskId":"I1"}' }));
  expect(heard).toHaveBeenCalledWith(taskReview('I1'));
  expect(result.current.state).toBeUndefined();
  stop();
});

test('a local review event reaches the review listeners with its workspace\'s key; one naming neither a task nor a workspace is dropped (#345)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onReviewEvent(heard);
  renderHook(() => useHiveState());
  const review = (data: unknown): void => FakeSource.last?.listeners.review?.(new MessageEvent('review', { data: JSON.stringify(data) }));
  review({ type: 'review', workspace: 'hive' });
  review({ type: 'review', workspace: 7 });
  review({ type: 'review' });
  expect(heard.mock.calls).toEqual([['/workspaces/hive']]);
  stop();
});

test('a named prReview event reaches the PR listeners with its link, never the State (#592)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onPrReviewEvent(heard);
  const { result } = renderHook(() => useHiveState());
  FakeSource.last?.listeners.prReview?.(new MessageEvent('prReview', { data: '{"type":"prReview","url":"https://github.com/acme/app/pull/7"}' }));
  expect(heard).toHaveBeenCalledWith('https://github.com/acme/app/pull/7');
  expect(result.current.state).toBeUndefined();
  stop();
});

test('an editorInstall event reaches the install listeners (#780)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onEditorInstall(heard);
  renderHook(() => useHiveState());
  const event = { kind: 'server', id: 'pyright', machine: 'local', state: { state: 'absent' } };
  FakeSource.last?.listeners.editorInstall?.(new MessageEvent('editorInstall', { data: JSON.stringify(event) }));
  expect(heard).toHaveBeenCalledWith(event);
  stop();
});

test('a console event reaches the console listeners, never the State (#780)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onConsoleChange(heard);
  const { result } = renderHook(() => useHiveState());
  FakeSource.last?.listeners.console?.(new MessageEvent('console', { data: '{"type":"console"}' }));
  expect(heard).toHaveBeenCalledTimes(1);
  expect(result.current.state).toBeUndefined();
  stop();
});

test('a named readModel event reaches the read model listeners with its repository and kinds, never the State (#182)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onReadModelEvent(heard);
  const { result } = renderHook(() => useHiveState());
  FakeSource.last?.listeners.readModel?.(new MessageEvent('readModel', { data: '{"type":"readModel","repository":"acme/site","kinds":["issues","comments"]}' }));
  expect(heard).toHaveBeenCalledWith({ repository: 'acme/site', kinds: ['issues', 'comments'] });
  expect(result.current.state).toBeUndefined();
  stop();
});

test('a readModel event whose repository is no string or whose kinds are no string array is dropped (#182)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onReadModelEvent(heard);
  renderHook(() => useHiveState());
  const malformed = [
    { repository: 7, kinds: ['issues'] }, { kinds: ['issues'] }, { repository: 'acme/site' },
    { repository: 'acme/site', kinds: 'issues' }, { repository: 'acme/site', kinds: ['issues', 3] },
  ];
  for (const data of malformed) FakeSource.last?.listeners.readModel?.(new MessageEvent('readModel', { data: JSON.stringify({ type: 'readModel', ...data }) }));
  expect(heard).not.toHaveBeenCalled();
  stop();
});

test('a named tree event reaches the tree listeners with its activity and paths, or none; one with no activity or malformed paths is dropped (#502)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onTreeEvent(heard);
  const { result } = renderHook(() => useHiveState());
  const tree = (data: unknown): void => FakeSource.last?.listeners.tree?.(new MessageEvent('tree', { data: JSON.stringify(data) }));
  tree({ type: 'tree', activityId: 'a-I1', paths: ['src/a.ts'] });
  tree({ type: 'tree', activityId: 'a-I1' });
  tree({ type: 'tree', paths: ['x'] });
  tree({ type: 'tree', activityId: 'a-I1', paths: 'x' });
  tree({ type: 'tree', activityId: 'a-I1', paths: [3] });
  expect(heard.mock.calls).toEqual([[{ type: 'tree', activityId: 'a-I1', paths: ['src/a.ts'] }], [{ type: 'tree', activityId: 'a-I1' }]]);
  expect(result.current.state).toBeUndefined();
  stop();
});

test('the machineInstall and machines events reach their listeners, never the State (#1340)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const installs = vi.fn();
  const machines = vi.fn();
  const stops = [onMachineInstall(installs), onMachines(machines)];
  const { result } = renderHook(() => useHiveState());
  const send = (type: string, data: unknown): void => FakeSource.last?.listeners[type]?.(new MessageEvent(type, { data: JSON.stringify(data) }));
  const install = { machine: 'local', tool: 'gh', state: { state: 'running' } };
  const read = { type: 'machines', machine: 'wsl:Debian', machines: [], wsl: true };
  send('machineInstall', install);
  send('machines', read);
  expect(installs).toHaveBeenCalledWith(install);
  expect(machines).toHaveBeenCalledWith(read);
  expect(result.current.state).toBeUndefined();
  for (const stop of stops) stop();
});

test('a malformed machineInstall or machines event is dropped (#1340)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stops = [onMachineInstall(heard), onMachines(heard)];
  renderHook(() => useHiveState());
  const send = (type: string, data: unknown): void => FakeSource.last?.listeners[type]?.(new MessageEvent(type, { data: JSON.stringify(data) }));
  send('machineInstall', { machine: 'local', tool: 'gh', state: null });
  send('machineInstall', { machine: 'local', state: { state: 'running' } });
  send('machines', { machine: 'wsl:Debian' });
  send('machines', { machines: [] });
  expect(heard).not.toHaveBeenCalled();
  for (const stop of stops) stop();
});

test('a state event brings the picks beside the state (#1394)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const { result } = renderHook(() => useHiveState());
  const picks = { places: { I1: 1 }, holds: {} };
  const source = FakeSource.last as unknown as { onmessage(event: MessageEvent): void };
  act(() => source.onmessage(new MessageEvent('message', { data: JSON.stringify({ workers: [], effective: {}, picks }) })));
  expect(result.current.picks).toEqual(picks);
});

test('a proposal event reaches its listeners with its workspace; one whose workspace is no string is dropped (#1410)', () => {
  vi.stubGlobal('EventSource', FakeSource);
  const heard = vi.fn();
  const stop = onProposalEvent(heard);
  const { result } = renderHook(() => useHiveState());
  const send = (data: unknown): void => FakeSource.last?.listeners.proposal?.(new MessageEvent('proposal', { data: JSON.stringify(data) }));
  send({ type: 'proposal', workspace: 'hive' });
  send({ type: 'proposal', workspace: 7 });
  expect(heard.mock.calls).toEqual([['hive']]);
  expect(result.current.state).toBeUndefined();
  stop();
});
