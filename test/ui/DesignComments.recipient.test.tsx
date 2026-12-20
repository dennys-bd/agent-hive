import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DesignComments } from '@/components/DesignComments';
import { useDesignComments } from '@/hooks/use-design-comments';
import { useCommentCanvas } from '@/hooks/use-design-pins';
import { setLanguage } from '@/i18n';
import { type Activity, type LocalActivity, localKey } from '@/lib/activities';
import { rememberFocus } from '@/lib/session-focus';
import { toast } from '@/lib/toast';
import { NEW_DESIGN_SESSION, type Session } from '../../src/types';
import { localPairOf } from '../fixtures/work';
import { area, PATH, REVIEW } from './design-review';
import { activityOf, callsTo, fakeHive, type FakeHive, holdRoute, SESSIONS } from './diff-harness';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

// Where a design's comments go (#1266): the designer's session by default, in the workspace whose agents hold hive:designer
const LAUNCH_OPTIONS = '/launch-options?workspace=hive';
const WITH_DESIGNER = { claude: { aliases: [], versions: [], specializedAgents: [{ name: 'hive:designer', description: 'draws' }], skills: [], args: [] } };
const PLAIN: Session = { ...SESSIONS[0], id: '1a2b3c4d-0000-4000-8000-000000000001', lastUsedAt: 'T9' };
const DESIGNER: Session = { ...SESSIONS[0], id: '750fe5b0-0000-4000-8000-000000000002', lastUsedAt: 'T5', launch: { specializedAgent: 'hive:designer' } };

const onTask = (...sessions: Session[]): Activity => activityOf({ records: [{ id: 'a-I1', taskIds: ['I1'], sessions }] });
const onLocal = (...sessions: Session[]): LocalActivity =>
  ({ kind: 'local', ...localPairOf('hive', sessions), workspace: 'hive', runs: [], sessions: [], kept: sessions.map((session) => ({ session, status: 'empty' })) });

let hive: FakeHive;
beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  setLanguage('pt');
  hive = fakeHive();
  hive.review = REVIEW;
  hive.answers['GET /workspaces/hive/review'] = REVIEW;
  hive.answers[`GET ${LAUNCH_OPTIONS}`] = WITH_DESIGNER;
  for (const key of ['I1', localKey('hive')]) rememberFocus(key, PLAIN.id); // the store outlives each test: every one starts with the plain session in focus
});
afterEach(() => vi.unstubAllGlobals());

const NO_RECTS = new Map();
function Panel({ activity }: { activity: Activity }) {
  const model = useDesignComments(activity, PATH);
  const canvas = useCommentCanvas(model);
  return <DesignComments model={model} tab={canvas.tab} selection={canvas.selection} rects={NO_RECTS} onTab={canvas.setTab} onSelect={canvas.selectItem} onHide={() => undefined} />;
}
const line = (name = 'sessão'): HTMLElement => screen.getByRole('button', { name });
const says = async (text: string, name?: string): Promise<void> => { await waitFor(() => expect(line(name)).toHaveTextContent(text)); };
const sendAll = (): HTMLElement => screen.getByRole('button', { name: 'enviar 1 rascunho' });

test.each([
  ['pt', 'sessão', 'para claude designer 750fe5b0 · a última sessão de designer', 'nenhuma sessão de designer · abre uma nova em #1'],
  ['en', 'session', 'to claude designer 750fe5b0 · the latest designer session', 'no designer session · opens a new one in #1'],
] as const)('the line under send says the latest designer session, or the new one it opens, with another session in focus (%s, #1266)', async (language, name, latest, opens) => {
  setLanguage(language);
  const view = render(<Panel activity={onTask(PLAIN, DESIGNER)} />);
  await says(latest, name);
  expect(within(line(name)).getByText('claude designer')).toHaveClass('text-foreground');
  view.unmount();
  render(<Panel activity={onTask(PLAIN)} />);
  await says(opens, name);
});

test('while the agents load, and when they cannot be read, the recipient is the session in focus (#1266)', async () => {
  const held = holdRoute('GET', LAUNCH_OPTIONS);
  const view = render(<Panel activity={onTask(PLAIN, DESIGNER)} />);
  await says('para claude 1a2b3c4d · a sessão em foco');
  held.release();
  await says('para claude designer 750fe5b0 · a última sessão de designer');
  view.unmount();
  const inner = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    (String(input) === LAUNCH_OPTIONS ? new Response(JSON.stringify({ error: 'no' }), { status: 500 }) : inner(input, init))));
  render(<Panel activity={onTask(PLAIN, DESIGNER)} />);
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('no'));
  await says('para claude 1a2b3c4d · a sessão em foco');
});

test.each([
  ['a task', onTask, '/tasks/I1/review'], ['a local activity', onLocal, '/workspaces/hive/review'],
] as const)('on %s, send all and a draft\'s send go to the latest designer session (#1266)', async (_name, activity, route) => {
  const user = userEvent.setup();
  render(<Panel activity={activity(PLAIN, DESIGNER)} />);
  await says('a última sessão de designer');
  await user.click(sendAll());
  await waitFor(() => expect(sendAll()).toBeEnabled());
  expect(callsTo(hive, 'POST', `${route}/submit`).map((c) => c.body)).toEqual([{ skip: [], kind: 'design', path: PATH, to: DESIGNER.id }]);
  await user.click(within(screen.getByText('a draft').closest('li') as HTMLElement).getByRole('button', { name: 'enviar' }));
  await waitFor(() => expect(callsTo(hive, 'DELETE', `${route}/drafts/D5`)).toHaveLength(1));
  expect(callsTo(hive, 'POST', `${route}/threads`).map((c) => c.body)).toEqual([{ anchor: area(5), text: 'a draft', to: [DESIGNER.id] }]);
});

test('a new designer session that could not be opened is named in the toast and on its undelivered comment (#1266)', async () => {
  const user = userEvent.setup();
  const [withAgent, ...rest] = REVIEW.threads;
  hive.review = { ...REVIEW, threads: [{ ...withAgent, participants: [], messages: [{ ...withAgent.messages[0], failed: true, pending: [NEW_DESIGN_SESSION] }] }, ...rest] };
  hive.answers['POST /tasks/I1/review/submit'] = { failed: [NEW_DESIGN_SESSION], reached: [] };
  render(<Panel activity={onTask(PLAIN)} />);
  await says('nenhuma sessão de designer · abre uma nova em #1');
  expect(screen.getByText('com o agente · nova sessão designer')).toBeInTheDocument();
  await user.click(sendAll());
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('não entregue a nova sessão designer'));
});
