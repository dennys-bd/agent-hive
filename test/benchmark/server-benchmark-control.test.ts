import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { benchmarkReduce } from '../../src/benchmark-reducer.js';
import type { StartAnswer } from '../../src/benchmark/runner.js';
import type { WakeDeadline } from '../../src/benchmark/runner-sleep.js';
import { registerBenchmarkControlRoutes } from '../../src/server-benchmark-control.js';
import type { BenchmarkEvent, Experiment, ExperimentStatus } from '../../src/types.js';
import type { Logger } from '../../src/log.js';
import { fakeLog } from '../fakes.js';
import { experiment, run, stateWith } from './fixtures.js';

function routes(t: TestContext, exp: Experiment, stub: { live?: boolean; answer?: StartAnswer; leak?: string; later?: Experiment; concurrentTimeoutMs?: number; log?: Logger; machines?: Record<string, string> } = {}) {
  let lives = 0;
  let reads = 0; // the first read is the request's own; `later` is what a read at dispatch time finds
  let state = { ...stateWith(exp), workspaceMachines: stub.machines ?? {} }; // #932: the workspaces not on local
  const calls: unknown[][] = [];
  const events: BenchmarkEvent[] = [];
  const app = express();
  app.use(express.json());
  registerBenchmarkControlRoutes(app, {
    requireLive: () => {
      lives += 1;
      return { get state() { if (reads++ === 1 && stub.later !== undefined) state = stateWith(stub.later); return state; } };
    },
    dispatch: async (event) => { events.push(event); state = benchmarkReduce(state, event); }, log: stub.log ?? fakeLog().log,
    runner: {
      run: async (id) => {
        calls.push(['run', id]);
        // a pace edit that lands while the runner decides
        if (stub.concurrentTimeoutMs !== undefined) {
          const pace = state.benchmark.experiments[0].pace;
          state = benchmarkReduce(state, { type: 'benchmarkEdited', id, patch: { pace: { ...pace, runTimeoutMs: stub.concurrentTimeoutMs } } });
        }
        return stub.answer ?? 'started';
      },
      sleep: async (id, reason, wakeAt) => { calls.push(['sleep', id, reason, wakeAt]); },
      wake: async (id, deadline) => { calls.push(['wake', id, deadline]); },
      cancel: async (id) => { calls.push(['cancel', id]); },
      isLive: () => stub.live ?? false,
      blindness: async (e) => { calls.push(['blindness', e.pace.pairs]); return stub.leak; },
    },
  });
  // A wildcard bind can share its port number with another test's 127.0.0.1 server under the parallel run
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const ready = once(server, 'listening');
  const post = async (path: string, body: unknown = {}): Promise<[number, unknown]> => {
    await ready;
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/benchmark/experiments`;
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  return { post, calls, events, lives: () => lives };
}
const codeOf = ([status, body]: [number, unknown]): [number, string] => [status, (body as { error: string }).error];
const NOTHING_MISSING = experiment({ status: 'done', pace: { ...experiment().pace, pairs: 1 }, rounds: [
  { n: 1, runs: [run('aaaa1', { status: 'done' }), run('aaaa2', { armId: 'a2', status: 'done' })] },
] });

test('run on a draft, or on a done experiment with missing runs, checks the blindness and starts the runner: 202; an unknown experiment is 404 (#472)', async (t) => {
  for (const status of ['draft', 'done'] as ExperimentStatus[]) {
    const h = routes(t, experiment({ status }));
    assert.deepEqual(await h.post('/exp-1/run'), [202, { ok: true }], status);
    assert.deepEqual(h.calls, [['blindness', 3], ['run', 'exp-1']], status);
  }
  const h = routes(t, experiment());
  assert.deepEqual(codeOf(await h.post('/nope/run')), [404, 'unknown_experiment']);
  assert.deepEqual(h.calls, []);
});

test("each route answers 409 when the experiment's status refuses it, and nothing reaches the runner or the state (#472)", async (t) => {
  const cases: [ExperimentStatus, string, unknown][] = [
    ['running', '/run', {}], ['sleeping', '/run', {}], ['draft', '/sleep', { reason: 'night' }], ['sleeping', '/sleep', { reason: 'night' }],
    ['running', '/wake', {}], ['draft', '/wake', {}], ['done', '/wake', {}], ['draft', '/more-rounds', { pairs: 1 }],
    ['draft', '/stop-after-round', {}], ['done', '/stop-after-round', {}],
    // #1122: a cancelled experiment never runs, sleeps, wakes or gets more rounds again; only a live one is cancelled
    ['cancelled', '/run', {}], ['cancelled', '/more-rounds', { pairs: 1 }], ['cancelled', '/sleep', { reason: 'night' }], ['cancelled', '/wake', {}],
    ['cancelled', '/stop-after-round', {}], ['draft', '/cancel', {}], ['done', '/cancel', {}], ['cancelled', '/cancel', {}],
  ];
  for (const [status, path, body] of cases) {
    const h = routes(t, experiment({ status }));
    assert.deepEqual(codeOf(await h.post(`/exp-1${path}`, body)), [409, 'status'], `${path} while ${status}`);
    assert.deepEqual([h.calls, h.events], [[], []], `${path} while ${status}`);
  }
});

test('run answers 409 with nothing missing, while this Hive runs the experiment, and when another Hive holds its lock (#472)', async (t) => {
  assert.deepEqual(codeOf(await routes(t, NOTHING_MISSING).post('/exp-1/run')), [409, 'nothing_missing']);
  const live = routes(t, experiment(), { live: true });
  assert.deepEqual(codeOf(await live.post('/exp-1/run')), [409, 'live']);
  assert.deepEqual(live.calls, []);
  assert.deepEqual(codeOf(await routes(t, experiment(), { answer: 'locked' }).post('/exp-1/run')), [409, 'locked']);
});

test('a bad body answers 400 and reaches nothing (#472)', async (t) => {
  const cases: [ExperimentStatus, string, unknown][] = [
    ['running', '/more-rounds', {}], ['running', '/more-rounds', { pairs: 0 }], ['running', '/more-rounds', { pairs: 1.5 }], ['running', '/more-rounds', { pairs: '2' }],
    ['running', '/more-rounds', { pairs: 101 }], ['running', '/sleep', {}], ['running', '/sleep', { reason: 3 }], ['running', '/sleep', { reason: '   ' }],
    ['running', '/sleep', { reason: 'x'.repeat(501) }], ['running', '/sleep', { reason: 'x', wakeAt: '7:00' }], ['running', '/sleep', { reason: 'x', wakeAt: '24:00' }],
    ['sleeping', '/wake', { deadline: 'later' }], ['sleeping', '/wake', { deadline: { until: '25:00' } }],
  ];
  for (const [status, path, body] of cases) {
    const h = routes(t, experiment({ status }));
    assert.deepEqual(codeOf(await h.post(`/exp-1${path}`, body)), [400, 'bad_body'], JSON.stringify(body));
    assert.deepEqual([h.calls, h.events], [[], []], JSON.stringify(body));
  }
});

test('run with a blindness hit answers 422 with the word and where, and starts nothing (#472)', async (t) => {
  const h = routes(t, experiment(), { leak: 'blindness: "benchmark" in task T1' });
  assert.deepEqual(await h.post('/exp-1/run'), [422, { error: 'blindness', message: 'blindness: "benchmark" in task T1' }]);
  assert.deepEqual(h.calls, [['blindness', 3]]);
});

test('stop-after-round dispatches it: 200; more-rounds adds pairs to a live experiment (200) and starts a done one as run does (202) (#472)', async (t) => {
  for (const status of ['running', 'sleeping'] as ExperimentStatus[]) {
    const h = routes(t, experiment({ status }));
    assert.deepEqual(await h.post('/exp-1/stop-after-round'), [200, { ok: true }]);
    assert.deepEqual(h.events, [{ type: 'benchmarkStopAfterRound', id: 'exp-1', on: true }]);
  }
  const running = routes(t, experiment({ status: 'running' }));
  assert.deepEqual(await running.post('/exp-1/more-rounds', { pairs: 2 }), [200, { ok: true }]);
  assert.deepEqual(running.events, [{ type: 'benchmarkEdited', id: 'exp-1', patch: { pace: { ...experiment().pace, pairs: 5 } } }]);
  assert.deepEqual(running.calls, []);
  const done = routes(t, NOTHING_MISSING);
  assert.deepEqual(await done.post('/exp-1/more-rounds', { pairs: 2 }), [202, { ok: true }]);
  assert.deepEqual(done.events, [{ type: 'benchmarkEdited', id: 'exp-1', patch: { pace: { ...NOTHING_MISSING.pace, pairs: 3 } } }]);
  assert.deepEqual(done.calls, [['blindness', 3], ['run', 'exp-1']]);
  const leaking = routes(t, NOTHING_MISSING, { leak: 'blindness: "x" in seed/ref.md' });
  assert.equal((await leaking.post('/exp-1/more-rounds', { pairs: 2 }))[0], 422);
  assert.deepEqual(leaking.events, []);
});

test('sleep hands the reason and wakeAt to the runner: 200; wake hands each deadline, absent included: 202 (#472)', async (t) => {
  const sleeping = routes(t, experiment({ status: 'running' }));
  assert.deepEqual(await sleeping.post('/exp-1/sleep', { reason: 'night', wakeAt: '07:00' }), [200, { ok: true }]);
  assert.deepEqual(await sleeping.post('/exp-1/sleep', { reason: '  lunch ' }), [200, { ok: true }]);
  assert.deepEqual(sleeping.calls, [['sleep', 'exp-1', 'night', '07:00'], ['sleep', 'exp-1', 'lunch', undefined]]);
  const deadlines: (WakeDeadline | undefined)[] = ['finish-round', { until: '09:30' }, 'none', undefined];
  for (const deadline of deadlines) {
    const h = routes(t, experiment({ status: 'sleeping' }));
    assert.deepEqual(await h.post('/exp-1/wake', deadline === undefined ? {} : { deadline }), [202, { ok: true }]);
    assert.deepEqual(h.calls, [['wake', 'exp-1', deadline]]);
  }
});

test('more-rounds adds its pairs to the pace the state has when it dispatches, not the one the request read (#472)', async (t) => {
  const h = routes(t, experiment({ status: 'running' }), { later: experiment({ status: 'running', pace: { ...experiment().pace, pairs: 4 } }) });
  assert.deepEqual(await h.post('/exp-1/more-rounds', { pairs: 2 }), [200, { ok: true }]);
  assert.deepEqual(h.events, [{ type: 'benchmarkEdited', id: 'exp-1', patch: { pace: { ...experiment().pace, pairs: 6 } } }]);
});

test('more-rounds on a done experiment puts the pace back when the runner does not start it (#472)', async (t) => {
  for (const answer of ['locked', 'live'] as StartAnswer[]) {
    const h = routes(t, NOTHING_MISSING, { answer });
    assert.equal((await h.post('/exp-1/more-rounds', { pairs: 2 }))[0], 409, answer);
    assert.deepEqual(h.events.map((e) => e.type === 'benchmarkEdited' && e.patch.pace?.pairs), [3, 1], answer);
  }
});

test('more-rounds undo takes back only its pairs: a pace edited meanwhile keeps its other fields (#472)', async (t) => {
  const h = routes(t, NOTHING_MISSING, { answer: 'locked', concurrentTimeoutMs: 999 });
  assert.equal((await h.post('/exp-1/more-rounds', { pairs: 2 }))[0], 409);
  assert.equal(h.lives(), 1, 'requireLive answers the response itself, so it is asked once per request');
  const paces = h.events.flatMap((e) => (e.type === 'benchmarkEdited' && e.patch.pace !== undefined ? [e.patch.pace] : []));
  assert.deepEqual(paces.map((p) => [p.pairs, p.runTimeoutMs]), [[3, NOTHING_MISSING.pace.runTimeoutMs], [1, 999]]);
});

test('every refusal of the control routes reaches the log with its code and message (#465)', async (t) => {
  const { log, lines } = fakeLog();
  const h = routes(t, NOTHING_MISSING, { log });
  assert.deepEqual(codeOf(await h.post('/exp-1/run')), [409, 'nothing_missing']);
  assert.ok(lines.some((l) => l.startsWith('WARN benchmark exp-1: run refused 409 nothing_missing: every run of every round has run')), lines.join('\n'));
  await h.post('/exp-1/more-rounds', { pairs: 0 });
  assert.ok(lines.some((l) => l.includes('more-rounds refused 400 bad_body')), lines.join('\n'));
});

test('run and more-rounds of an experiment whose workspace is on wsl:X answer 409 machine_remote and never reach the runner (#932)', async (t) => {
  const exp = experiment({ status: 'done' });
  const h = routes(t, exp, { machines: { [exp.workspace]: 'wsl:X' } });
  const remote = [409, { error: 'machine_remote', message: 'the benchmark runs on this computer only; the workspace is on wsl:X' }];
  assert.deepEqual(await h.post('/exp-1/run'), remote);
  assert.deepEqual(await h.post('/exp-1/more-rounds', { pairs: 1 }), remote);
  assert.deepEqual([h.calls, h.events], [[], []]);
});

test('cancel hands a running or a sleeping experiment to the runner and answers 200 once it returned; an unknown experiment is 404 (#1122)', async (t) => {
  for (const status of ['running', 'sleeping'] as ExperimentStatus[]) {
    const h = routes(t, experiment({ status }));
    assert.deepEqual(await h.post('/exp-1/cancel'), [200, { ok: true }], status);
    assert.deepEqual(h.calls, [['cancel', 'exp-1']], status);
  }
  const h = routes(t, experiment({ status: 'running' }));
  assert.deepEqual(codeOf(await h.post('/nope/cancel')), [404, 'unknown_experiment']);
  assert.deepEqual(h.calls, []);
});
