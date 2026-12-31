import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Worker } from '../../src/types';
import { PanelHead } from '@/components/monitor/PanelHead';
import { PanelSessions } from '@/components/monitor/PanelSessions';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { type PanelChip, panelChips } from '@/lib/monitor-panel';
import { asleepTask, liveTask, localOf, noActions, NO_RUNS, runOf, S1, S2, sessionOf, taskOf, terminalOf } from './monitor-panel-harness';

// A monitor's panel's title row and sessions row (#964)
beforeEach(() => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"name":"hive","branch":"main"}]', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sessions = (activity: Activity, shownKey?: string, onPick: (chip: PanelChip) => void = vi.fn()) => {
  const chips = panelChips(activity);
  return <PanelSessions activity={activity} chips={chips} shown={chips.find((chip) => chip.key === shownKey)} workers={[]} commandRuns={NO_RUNS} onPick={onPick} />;
};
const two = taskOf('I1', { sessions: [{ session: sessionOf(S1), status: 'empty' }, { session: sessionOf(S2), status: 'empty' }], terminals: [terminalOf('T1')] });
const head = (activity: Activity, workers: Worker[] = [], over: Partial<ComponentProps<typeof PanelHead>> = {}) =>
  <PanelHead activity={activity} workers={workers} position={1} isPinned isExpanded={false} size="1x1" actions={noActions} {...over} />;

test('the title row: the workspace, the title whole in its tooltip, the status as a dot and its word (#964)', () => {
  render(head(liveTask('I1', 'W1', S1)));
  expect(screen.getByTitle('hive')).toBeInTheDocument();
  expect(screen.getByTitle('#1 Task 1')).toHaveTextContent('#1 Task 1');
  expect(screen.getByTitle('trabalhando')).toHaveClass('text-working');
  expect(screen.getByTitle('trabalhando').querySelector('[aria-hidden]')).toHaveClass('bg-working');
});

test('a sleeping activity reads dormindo, one with its own word that word, a local activity local (#964)', () => {
  const { rerender } = render(head(asleepTask('I1', S1)));
  expect(screen.getByText('dormindo')).toBeInTheDocument();
  rerender(head({ ...asleepTask('I1', S1), status: 'working' })); // a commands stage: the task works, its session sleeps
  expect(screen.getByTitle('dormindo')).toHaveClass('text-muted-foreground');
  rerender(head(taskOf('I1', { status: 'external', word: { text: 'aguarda CI', title: '2 checks', className: 'text-external', dot: 'bg-external' } })));
  expect(screen.getByTitle('2 checks')).toHaveTextContent('aguarda CI');
  rerender(head(localOf({ sleeping: true })));
  expect(screen.getByTitle('local')).toHaveTextContent('local');
});

test('an API error\'s wait says in its tooltip how long is left (#964)', () => {
  const activity = taskOf('I1', { status: 'backoff' });
  const until = new Date(Date.now() + 5.5 * 60_000).toISOString();
  const worker = { id: 'w1', status: 'backoff', activityId: activity.activity.id, backoff: { until } } as Worker;
  render(head(activity, [worker]));
  expect(screen.getByTitle('aguardando · 5m')).toHaveTextContent('aguardando');
});

test('below 270px the word leaves the sight and stays for a screen reader; a word with no dot stays (#964)', () => {
  const { rerender } = render(head(liveTask('I1', 'W1', S1)));
  expect(screen.getByText('trabalhando')).toHaveClass('@max-[270px]:sr-only');
  rerender(head(taskOf('I1', { status: 'empty', word: { text: 'PR aberto', className: 'text-external' } })));
  expect(screen.getByText('PR aberto')).not.toHaveClass('@max-[270px]:sr-only');
});

test('the sessions row: a button per chip, the shown one pressed and filled; a click picks (#964)', async () => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  render(sessions(two, S1, onPick));
  const group = within(screen.getByRole('group', { name: 'sessão exibida' }));
  const [first, second, terminal] = group.getAllByRole('button');
  expect([first, second, terminal].map((chip) => chip.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
  expect(first).toHaveTextContent('11111111');
  expect(terminal).toHaveTextContent('terminal');
  expect(first).toHaveClass('bg-accent');
  expect(second).not.toHaveClass('bg-accent');
  await user.click(second);
  expect(onPick.mock.calls.map(([chip]) => (chip as PanelChip).key)).toEqual([S2]);
});

test('the shown chip is brought into its row by the row\'s own scroll, which moves no ancestor: the monitor\'s grid scrolls too (#964)', () => {
  const intoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  // a row 100 wide over three chips of 80, laid out from its scroll
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.tagName !== 'BUTTON') return new DOMRect(0, 0, 100, 28);
    const row = this.parentElement!;
    return new DOMRect([...row.children].indexOf(this) * 80 - row.scrollLeft, 0, 80, 28);
  });
  const { rerender } = render(sessions(two, S1));
  const row = screen.getByRole('group');
  expect(row.scrollLeft).toBe(0);
  rerender(sessions(two, 'T1'));
  expect(row.scrollLeft).toBe(140);
  rerender(sessions(two, S2));
  expect(row.scrollLeft).toBe(80);
  expect(intoView).not.toHaveBeenCalled();
});

test('a single chip takes no fill, and no chip leaves no group (#964)', () => {
  const { rerender } = render(sessions(liveTask('I1', 'W1', S1), S1));
  expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button')).not.toHaveClass('bg-accent');
  rerender(sessions(taskOf('I1')));
  expect(screen.queryByRole('group')).not.toBeInTheDocument();
});

test('the meta: the stage and the time, the time alone outside the flow, the checkout and its branch for a local activity (#964)', async () => {
  const run = runOf('W1');
  const activity = taskOf('I1', { runs: [run], sessions: [{ session: sessionOf(S1), run, status: 'working' }] });
  const { rerender } = render(sessions(activity, S1));
  expect(screen.getByText('dev · 0m')).toBeInTheDocument();
  rerender(sessions({ ...activity, task: { ...activity.task, stage: undefined } }, S1));
  expect(screen.getByText('0m')).toBeInTheDocument();
  rerender(sessions(localOf()));
  expect(screen.getByText('checkout')).toBeInTheDocument();
  expect(await screen.findByText('checkout · main')).toBeInTheDocument();
});

test('the position comes first, for the eye alone, with its key in the tooltip up to the ninth (#965)', () => {
  const { rerender } = render(head(liveTask('I1', 'W1', S1), [], { position: 9 }));
  expect(screen.getByText('9')).toHaveAttribute('aria-hidden', 'true');
  expect(screen.getByText('9')).toHaveAttribute('title', 'focar · Alt+9');
  rerender(head(liveTask('I1', 'W1', S1), [], { position: 10 }));
  expect(screen.getByText('10')).not.toHaveAttribute('title');
});

test('only a panel that is not pinned has the pin; every one has the menu (#965, #966)', () => {
  const { rerender } = render(head(liveTask('I1', 'W1', S1)));
  const names = (): (string | null)[] => screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
  expect(names()).toEqual(['menu do painel de #1 Task 1']);
  rerender(head(liveTask('I1', 'W1', S1), [], { isPinned: false }));
  expect(names()).toEqual(['fixar #1 Task 1 no monitor', 'menu do painel de #1 Task 1']);
  expect(screen.getByRole('button', { name: 'fixar #1 Task 1 no monitor' })).toHaveAttribute('title', 'fixar no monitor');
});
