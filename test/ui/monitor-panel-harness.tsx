import { act } from '@testing-library/react';
import { vi } from 'vitest';
import type { CommandRun } from '../../src/command-runs';
import type { MovedTab } from '../../src/tab-carry';
import type { LiveRun } from '../../src/task-runs';
import type { Session } from '../../src/types';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorGrid } from '@/components/monitor/MonitorGrid';
import { MonitorPanel, type MonitorPanelProps } from '@/components/monitor/MonitorPanel';
import type { PanelActions } from '@/components/monitor/panel-actions';
import type { CommandRuns } from '@/hooks/use-command-runs';
import { setLanguage } from '@/i18n';
import type { Activity, KeptTerminal, LocalActivity, TaskActivity } from '@/lib/activities';
import { resetMonitorFocus } from '@/lib/monitor-focus';
import { type MonitorView, updateMonitorView, withPin } from '@/lib/monitor-view';
import { localPairOf, taskPairOf } from '../fixtures/work';
import { FakeTerminal, FakeWebSocket, resetFakes } from './xterm-fakes';

// What the tests of a monitor's panel share (#964): activities as activitiesOf derives them, by literal
export const S1 = '11111111-0000-4000-8000-000000000001';
export const S2 = '22222222-0000-4000-8000-000000000002';

export const sessionOf = (id: string, lastUsedAt = '2026-07-05T09:00:00.000Z', extra: Partial<Session> = {}): Session =>
  ({ id, startedAt: lastUsedAt, stages: ['dev'], lastUsedAt, agent: 'claude', ...extra });
export const runOf = (ptyId: string, extra: Partial<LiveRun> = {}): LiveRun => ({ ptyId, label: 'Claude', kind: 'session', agent: 'claude', ...extra });
export const terminalOf = (terminalId: string, extra: Partial<KeptTerminal> = {}): KeptTerminal => ({ terminalId, label: 'Terminal', asleep: false, ...extra });
/** A command running in #1's activity (#973), as GET /command-runs lists it. */
export const commandRun = (over: Partial<CommandRun> = {}): CommandRun =>
  ({ name: 'hive test', activityId: 'a-I1', ptyId: 'R1', channelId: 'command:hive:hive test', state: 'running', startedAt: '2026-12-31T10:00:00.000Z', ...over }) as CommandRun;

export const taskOf = (itemId: string, over: Partial<TaskActivity> = {}): TaskActivity => ({
  kind: 'task', ...taskPairOf(itemId),
  task: { item: { itemId, id: itemId.slice(1), title: `Task ${itemId.slice(1)}`, body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true },
  runs: [], sessions: [], status: 'working', worker: false, ...over,
});

/** A task with one live session. */
export function liveTask(itemId: string, ptyId: string, id: string): TaskActivity {
  const run = runOf(ptyId);
  return taskOf(itemId, { runs: [run], sessions: [{ session: sessionOf(id), run, status: 'working' }] });
}

/** The same asleep, with its last run's pty when that is still known. */
export const asleepTask = (itemId: string, id: string, ptyId?: string): TaskActivity => taskOf(itemId, {
  sessions: [{ session: sessionOf(id), status: 'empty' }], slept: ptyId === undefined ? [] : [{ run: runOf(ptyId), sessionId: id }], status: 'empty', sleeping: true,
});

export const localOf = (over: Partial<LocalActivity> = {}, sessions: Session[] = []): LocalActivity =>
  ({ kind: 'local', ...localPairOf('hive', sessions), workspace: 'hive', runs: [], sessions: [], kept: [], ...over });

// The page around a panel. A file that mounts one declares its own vi.mock of the xterm packages, FocusTerminal as the Terminal: vitest hoists
// a mock per file

// jsdom lays nothing out and observes nothing: every element measures 800x600, and a test fires the observers still connected by hand
const observers = new Set<ResizeObserverCallback>();
class ResizeObserverSpy {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(): void {
    observers.add(this.callback);
  }
  unobserve(): void {}
  disconnect(): void {
    observers.delete(this.callback);
  }
}
export const layOut = (): void => act(() => { for (const callback of [...observers]) callback([], {} as ResizeObserver); });

export function setUpPanels(): void {
  setLanguage('pt');
  resetFakes();
  resetMonitorFocus();
  observers.clear();
  vi.stubGlobal('ResizeObserver', ResizeObserverSpy);
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
}
export function tearDownPanels(): void {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

const nothing = (): void => undefined;
/** What the monitor's slots hand a panel beyond its activity, all of it doing nothing (#966). */
export const SLOT: Omit<MonitorSlotProps, 'isShown' | 'activities' | 'sideTab'> = {
  isSideOpen: false, isSidebarOpen: false, workers: [], fontFamily: 'ui-monospace, monospace', fileLinks: false, showTask: nothing,
  openActivity: nothing, openRun: nothing, ops: { holdRun: nothing, replaceRun: nothing, releaseRun: nothing },
};
export const noActions: PanelActions = { open: nothing, toggleExpand: nothing, isWaking: false, dialog: null };
export const NO_RUNS: CommandRuns = { runs: [], seen: new Set() };
export const panel = (activity: Activity, props: Partial<MonitorPanelProps> = {}) =>
  <MonitorPanel key={activity.activity.id} activity={activity} position={1} isPinned isExpanded={false} size="1x1" commandRuns={NO_RUNS} {...SLOT} {...props} />;

/** The server: every GET what `reads` says of its url, else an empty list; every other request what `answerOf` says of its url. */
export function serve(answerOf: (url: string) => { status?: number; body: unknown } = () => ({ body: { ok: true } }), agents: string[] = [], reads: Record<string, unknown> = {}): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const read = { body: url.endsWith('/agents') ? { agents } : reads[url] ?? [] };
    const { status = 200, body }: { status?: number; body: unknown } = init?.method === 'POST' || init?.method === 'DELETE' ? answerOf(url) : read;
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));
}
/** What was posted to an activity, a pty or a terminal, in order; the view state's own saves are left out. */
export const posts = (): string[] =>
  vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && /^\/(activities|ptys|terminals)\//.test(String(url))).map(([url]) => String(url));
/** What an activity was asked to run (#973), without the grid each start carries. */
export const asks = (activityId = 'a-I1'): { command?: string; line?: string }[] =>
  vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === `/activities/${activityId}/run`).map(([, init]) => {
    const { command, line } = JSON.parse(String(init?.body)) as { command?: string; line?: string };
    return { command, line };
  });
/** Radix hands the focus back in a timer. */
export const afterRadix = (): Promise<void> => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 5); }));

/** The focused panel's keys off macOS, as the browser sends them. */
export const KEYS = {
  open: { key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true },
  expand: { key: 'Enter', code: 'Enter', ctrlKey: true, altKey: true, shiftKey: true },
  sleep: { key: '>', code: 'Period', ctrlKey: true, shiftKey: true },
} as const;

const socketsOf = (ptyId: string): FakeWebSocket[] => FakeWebSocket.all.filter((socket) => socket.path === `/ptys/${ptyId}/pty`);
/** The ptys a socket is open on, in the order they were dialled. */
export const attached = (): string[] => FakeWebSocket.all.filter((socket) => !socket.closed).map((socket) => socket.path.split('/')[2]);

/** The daemon answers the pty's last socket: it opens and replays `frame`, which xterm parses. */
export function answer(ptyId: string, frame = 'hi'): void {
  act(() => {
    const socket = socketsOf(ptyId).at(-1);
    socket?.open();
    socket?.receive(frame);
    for (const term of FakeTerminal.all) term.parse();
  });
}
/** The daemon closes the pty's last socket. */
export const endOf = (ptyId: string): void => act(() => socketsOf(ptyId).at(-1)?.end());

const messagesOf = (ptyId: string): { type: string; data?: string }[] => socketsOf(ptyId).flatMap((socket) => socket.sent.map((text) => JSON.parse(text) as { type: string; data?: string }));
/** What was typed into the pty, over every socket it had. */
export const typedInto = (ptyId: string): (string | undefined)[] => messagesOf(ptyId).filter(({ type }) => type === 'input').map(({ data }) => data);
/** The grids posted to the pty, over every socket it had. */
export const sizesOf = (ptyId: string): unknown[] => messagesOf(ptyId).filter(({ type }) => type === 'resize');

/** A key pressed wherever the DOM focus is: only a terminal that has it, and reads keys, hears it. */
export function press(data: string): void {
  const term = FakeTerminal.all.find((one) => !one.disposed && one.textarea === document.activeElement);
  if (term !== undefined && term.options.disableStdin !== true) act(() => term.type(data));
}

/** window.hive as a panel uses it, with `first` as the tabs out; `change` is main's signal over a new list. */
export function fakeBridge(first: MovedTab[] = []) {
  let tabs = first;
  let signal: (() => void) | undefined;
  const detachedTabs = vi.fn(async () => tabs);
  const focusTab = vi.fn(async (_activity: string, _key: string) => true);
  vi.stubGlobal('hive', { detachedTabs, focusTab, onDetachedChanged: (callback: () => void) => { signal = callback; return () => { signal = undefined; }; } });
  const change = (next: MovedTab[]): Promise<void> => act(async () => {
    tabs = next;
    signal?.();
  });
  return { detachedTabs, focusTab, change, setSilently: (next: MovedTab[]): void => { tabs = next; } };
}
/** Lets every answer already on its way land. */
export const settle = (): Promise<void> => act(async () => undefined);

// The grid around the panels (#965)
export const grid = (activities: readonly Activity[], props: Partial<MonitorSlotProps> = {}) =>
  <MonitorGrid isShown activities={activities} sideTab="files" {...SLOT} {...props} />;

/** The page gives every element this size, and the observers hear of it. */
export function measure(width = 1400, height = 800): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
  layOut();
}

/** #1 to #count, each with one live session in W1 to W<count>. */
export const manyTasks = (count: number): TaskActivity[] =>
  Array.from({ length: count }, (_, i) => liveTask(`I${i + 1}`, `W${i + 1}`, `${String(i + 1).repeat(8)}-0000-4000-8000-000000000000`));

export const pin = (...keys: string[]): void =>
  act(() => updateMonitorView((view) => keys.reduce<MonitorView>((next, key) => withPin(next, key), view)));

/** The panels on the page, in their order. A terminal's own region has another name. */
export const drawn = (): string[] =>
  [...document.querySelectorAll('section')].map((section) => section.getAttribute('aria-label') ?? '').filter((name) => /^#\d+ Task \d+$/.test(name));
