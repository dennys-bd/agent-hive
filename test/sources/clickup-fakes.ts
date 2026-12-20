import type { ClickupCall, ClickupTask } from '../../src/sources/clickup-queries.js';

// The fakes of the ClickUp tests (#1246). Made-up ids: no test calls ClickUp
export const TEAM = '9001';
export const TASKS = `/v2/team/${TEAM}/task`;
const START = Date.parse('2026-12-01T10:00:00.000Z');
const MINUTE_MS = 60_000;
/** ClickUp's date, a string of milliseconds, `minute` minutes after the start; and the same instant as the store keeps it. */
export const at = (minute: number): string => String(START + minute * MINUTE_MS);
export const iso = (minute: number): string => new Date(START + minute * MINUTE_MS).toISOString();

export const task = (id: string, updated: number, extra: ClickupTask = {}): ClickupTask => ({
  id, custom_id: null, name: `Task ${id}`, markdown_description: `Body ${id}`, status: { status: 'to do', type: 'open', orderindex: 0 },
  date_created: at(0), date_updated: at(updated), archived: false, assignees: [{ id: 1, username: 'Ana Lima' }], tags: [{ name: 'api' }],
  parent: null, priority: null, custom_fields: [], dependencies: [], linked_tasks: [],
  list: { id: '901', name: 'Sprint' }, folder: { id: '801', name: 'Web', hidden: false }, space: { id: '701' }, ...extra,
});
export const page = (tasks: ClickupTask[], isLast = true) => ({ tasks, last_page: isLast });

export const queryOf = (path: string): URLSearchParams => new URL(path, 'https://clickup.example').searchParams;

/** Each path (query left out) answers its queue in order. An Error is thrown, as the transport would; a function is called for its answer. */
export function fakeClickup(answers: Record<string, unknown[]>): { call: ClickupCall; paths: string[] } {
  const queues = new Map(Object.entries(answers).map(([path, queue]) => [path, [...queue]]));
  const paths: string[] = [];
  const call: ClickupCall = async (path) => {
    paths.push(path);
    const queue = queues.get(path.split('?')[0]);
    if (queue === undefined || queue.length === 0) throw new Error(`unexpected ${path}`);
    const next = queue.shift();
    const answer: unknown = typeof next === 'function' ? next() : next;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { call, paths };
}
