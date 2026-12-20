import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDaemonClient } from '../../src/benchmark/daemon-client.js';
import { RefusedError } from '../../src/benchmark/auto-approve.js';
import { task } from './fixtures.js';

const SECRET = 'a'.repeat(64);
const ADDRESS = { port: 4321, secret: SECRET };
const enc = new TextEncoder();
const stream = (...chunks: string[]): ReadableStream<Uint8Array> => new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(enc.encode(chunk)); } }); // never closed, as /events is not

function fakeFetch(answer: (url: string, init: RequestInit) => Response): { fn: typeof fetch; seen: { url: string; init: RequestInit }[] } {
  const seen: { url: string; init: RequestInit }[] = [];
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    seen.push({ url: String(input), init });
    return answer(String(input), init);
  }) as typeof fetch;
  return { fn, seen };
}

test('state() and payload() read the first /events frame, past a ping and across chunks, with the home secret (#105)', async () => {
  const state = { tasks: [task(1, 'Spec')], workers: [], activities: [], activityRecords: [], signal: 'green', stages: [{ name: 'Spec' }] };
  const json = JSON.stringify(state);
  const f = fakeFetch(() => new Response(stream(': ping\n\n', `data: ${json.slice(0, 10)}`, `${json.slice(10)}\n\n`)));
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  assert.deepEqual(await client.state(), { tasks: state.tasks, stages: state.stages, workers: [], activities: [], activityRecords: [] });
  assert.deepEqual(await client.payload(), state);
  assert.equal(f.seen[0].url, 'http://127.0.0.1:4321/events');
  assert.equal((f.seen[0].init.headers as Record<string, string>)['x-hive-secret'], SECRET);
});

test('state() rejects in setup mode, on a refusal and with no daemon, and no message carries the secret (#105)', async () => {
  const client = (answer: () => Response, address: () => typeof ADDRESS | undefined = () => ADDRESS) => createDaemonClient('/home', { address, fetch: fakeFetch(answer).fn });
  const failures = [
    await client(() => new Response(stream('data: {"configured":false}\n\n'))).state().catch((err: Error) => err),
    await client(() => new Response('forbidden', { status: 403 })).state().catch((err: Error) => err),
    await client(() => new Response(''), () => undefined).state().catch((err: Error) => err),
  ];
  assert.deepEqual(failures.map((e) => (e as Error).message), ['GET /events: the daemon is not configured', 'GET /events: HTTP 403', 'the daemon of this home is not running']);
  for (const e of failures) assert.ok(!(e as Error).message.includes(SECRET));
});

test('setAuto POSTs auto true with the secret and the dashboard header, and a refusal rejects naming the route (#105)', async () => {
  const f = fakeFetch((url) => new Response('{}', { status: url.endsWith('local%3A3/auto') ? 409 : 200 }));
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  await client.setAuto('local:2');
  const { url, init } = f.seen[0];
  assert.equal(url, 'http://127.0.0.1:4321/tasks/local%3A2/auto');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), { auto: true });
  const headers = init.headers as Record<string, string>;
  assert.deepEqual([headers['x-hive-secret'], headers['x-hive-ui'], headers['content-type']], [SECRET, '1', 'application/json']);
  await assert.rejects(client.setAuto('local:3'), /^Error: POST \/tasks\/local:3\/auto: HTTP 409$/);
});

test('setGreen POSTs the green signal with the secret and the dashboard header: a booted daemon opens yellow, which starts no task (#105)', async () => {
  const f = fakeFetch((_url, init) => new Response('{}', { status: JSON.parse(String(init.body)).signal === 'green' ? 200 : 400 }));
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  await client.setGreen();
  const { url, init } = f.seen[0];
  assert.equal(url, 'http://127.0.0.1:4321/signal');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), { signal: 'green' });
  const headers = init.headers as Record<string, string>;
  assert.deepEqual([headers['x-hive-secret'], headers['x-hive-ui'], headers['content-type']], [SECRET, '1', 'application/json']);
  const refusing = createDaemonClient('/home', { address: () => ADDRESS, fetch: fakeFetch(() => new Response('{}', { status: 503 })).fn });
  await assert.rejects(refusing.setGreen(), /^Error: POST \/signal: HTTP 503$/);
});

test('state() rejects a frame that does not parse with a fixed message that quotes none of it (#473)', async () => {
  const f = fakeFetch(() => new Response(stream('data: {"tasks":[{"title":"private words"\n\n')));
  const err = await createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn }).state().catch((e: Error) => e);
  assert.equal((err as Error).message, 'GET /events: the first frame does not parse');
});

test('sleepRuns POSTs the pty ids to /ptys/sleep and continueActivity POSTs /activities/:id/continue, with the secret and the dashboard header; a refusal names the route (#472)', async () => {
  const f = fakeFetch((url) => new Response('{}', { status: url.includes('act%2F9') ? 409 : 200 }));
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  await client.sleepRuns(['r1', 'r2']);
  await client.continueActivity('act-1');
  assert.deepEqual(f.seen.map(({ url, init }) => [url, init.method, JSON.parse(String(init.body))]), [
    ['http://127.0.0.1:4321/ptys/sleep', 'POST', { ptyIds: ['r1', 'r2'] }],
    ['http://127.0.0.1:4321/activities/act-1/continue', 'POST', {}],
  ]);
  for (const { init } of f.seen) {
    const headers = init.headers as Record<string, string>;
    assert.deepEqual([headers['x-hive-secret'], headers['x-hive-ui'], headers['content-type']], [SECRET, '1', 'application/json']);
  }
  await assert.rejects(client.continueActivity('act/9'), /^Error: POST \/activities\/act\/9\/continue: HTTP 409$/);
});

test('state() carries the daemon\'s slept list when the frame has one, and none when it does not (#472)', async () => {
  const frame = { tasks: [], workers: [], activities: [], activityRecords: [] };
  const slept = [{ ptyId: 'r1', agent: 'claude', kind: 'stage', cause: 'all', at: 1 }];
  const read = async (body: object) => createDaemonClient('/home', { address: () => ADDRESS, fetch: fakeFetch(() => new Response(stream(`data: ${JSON.stringify(body)}\n\n`))).fn }).state();
  assert.deepEqual((await read({ ...frame, slept })).slept, slept);
  assert.equal((await read(frame)).slept, undefined);
  assert.equal((await read({ ...frame, slept: 'x' })).slept, undefined);
});

test('interventions() GETs /benchmark-run with the home secret and keeps the four fields of each intervention; a refusal rejects naming the route (#475)', async () => {
  const done = { at: '2026-10-22T10:00:00.000Z', action: 'POST /tasks/:id/approve', detail: '/tasks/RUN-1/approve', by: 'user' };
  const f = fakeFetch(() => Response.json({ marker: {}, interventions: [{ ...done, body: 'the user\'s words' }, { at: 1 }] }));
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  assert.deepEqual(await client.interventions(), [done]);
  assert.equal(f.seen[0].url, 'http://127.0.0.1:4321/benchmark-run');
  assert.equal((f.seen[0].init.headers as Record<string, string>)['x-hive-secret'], SECRET);
  const plain = createDaemonClient('/home', { address: () => ADDRESS, fetch: fakeFetch(() => new Response('', { status: 404 })).fn });
  await assert.rejects(plain.interventions(), /^Error: GET \/benchmark-run: HTTP 404$/);
});

test('approve, decompositionPreview and writeDecomposition reach the activity routes with the secret; a refusal quotes the route error (#1090)', async () => {
  const hive = { entries: [null, { flow: 'main' }, { flow: 'main', stage: 'Spec' }], entry: { flow: 'main' }, tasks: 2 };
  const f = fakeFetch((url, init) => {
    if (init.method === undefined) return Response.json({ goal: 'x', hive });
    if (url.includes('act-2')) return Response.json({ error: 'tarefa não aguarda aprovação' }, { status: 409 });
    return Response.json({ ok: true });
  });
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  await client.approve('act-1');
  assert.deepEqual(await client.decompositionPreview('act-1'), hive);
  await client.writeDecomposition('act-1', { flow: 'main' });
  assert.deepEqual(f.seen.map(({ url, init }) => [url, init.method, init.body === undefined ? undefined : JSON.parse(String(init.body))]), [
    ['http://127.0.0.1:4321/activities/act-1/approve', 'POST', {}],
    ['http://127.0.0.1:4321/activities/act-1/decomposition', undefined, undefined],
    ['http://127.0.0.1:4321/activities/act-1/decomposition', 'POST', { source: 'hive', entry: { flow: 'main' } }],
  ]);
  for (const { init } of f.seen) assert.equal((init.headers as Record<string, string>)['x-hive-secret'], SECRET);
  const refused = await client.approve('act-2').catch((err: unknown) => err);
  assert.ok(refused instanceof RefusedError);
  assert.equal(refused.message, 'POST /activities/act-2/approve: HTTP 409: tarefa não aguarda aprovação');
  const noHive = createDaemonClient('/home', { address: () => ADDRESS, fetch: fakeFetch(() => Response.json({ goal: 'x' })).fn });
  assert.equal(await noHive.decompositionPreview('act-1'), undefined, 'a Comb with no hive source answers no hive part');
});

test('a refusal quotes the route error on one line and cut short, and a body that is no JSON adds nothing (#1090)', async () => {
  const f = fakeFetch((url) => {
    if (url.includes('long')) return Response.json({ error: `line one\nline\u001b[31m two ${'x'.repeat(1000)}` }, { status: 502 });
    return new Response('not json', { status: 409 });
  });
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  const long = await client.approve('long').catch((err: unknown) => err);
  assert.ok(long instanceof RefusedError);
  assert.match(long.message, /^POST \/activities\/long\/approve: HTTP 502: line one line \[31m two x+$/);
  assert.ok(long.message.length < 400, 'the route error is cut short');
  await assert.rejects(client.approve('plain'), /^Error: POST \/activities\/plain\/approve: HTTP 409$/);
});

test("deleteActivity POSTs force true to the activity's delete route with the secret and the dashboard header, and a refusal rejects naming the route (#1110)", async () => {
  const f = fakeFetch((url) => new Response('{"error":"unexpected"}', { status: url.includes('act%3A2') ? 500 : 200 }));
  const client = createDaemonClient('/home', { address: () => ADDRESS, fetch: f.fn });
  await client.deleteActivity('act:1');
  const { url, init } = f.seen[0];
  assert.equal(url, 'http://127.0.0.1:4321/activities/act%3A1/delete');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), { force: true });
  const headers = init.headers as Record<string, string>;
  assert.deepEqual([headers['x-hive-secret'], headers['x-hive-ui']], [SECRET, '1']);
  await assert.rejects(client.deleteActivity('act:2'), /^Error: POST \/activities\/act:2\/delete: HTTP 500: unexpected$/);
});

test('state() keeps the rule floor the first frame carries beside the State, and leaves it out when absent or malformed (#1151)', async () => {
  const base = { tasks: [], stages: [], workers: [], activities: [], activityRecords: [] };
  const cap = { source: 'week', percent: 90, maxWorkers: 0 };
  const effective = { signal: 'green', maxWorkers: 0, floor: { signal: 'green', maxWorkers: 0 }, signalRules: [], capRules: [cap], disabledRules: [], stageCaps: {}, stageCapRules: {} };
  const read = (payload: object) => createDaemonClient('/home', { address: () => ADDRESS, fetch: fakeFetch(() => new Response(stream(`data: ${JSON.stringify(payload)}\n\n`))).fn }).state();
  assert.deepEqual(await read({ ...base, effective }), { ...base, effective: { floor: { signal: 'green', maxWorkers: 0 }, signalRules: [], capRules: [cap] } });
  assert.deepEqual(await read(base), base);
  assert.deepEqual(await read({ ...base, effective: { floor: 'red', signalRules: [], capRules: [] } }), base);
  assert.deepEqual(await read({ ...base, effective: { floor: { signal: 'red' }, signalRules: 'none', capRules: [] } }), base);
  assert.deepEqual(await read({ ...base, effective: { floor: { signal: 'blue' }, signalRules: [], capRules: [] } }), base);
  assert.deepEqual(await read({ ...base, effective: { floor: { signal: 'green', maxWorkers: 'x' }, signalRules: [], capRules: [] } }), base);
  const items = { floor: { signal: 'green', maxWorkers: 0 }, signalRules: [null], capRules: [null, { source: 'week' }, cap] };
  assert.deepEqual(await read({ ...base, effective: items }), { ...base, effective: { floor: { signal: 'green', maxWorkers: 0 }, signalRules: [], capRules: [cap] } });
});
