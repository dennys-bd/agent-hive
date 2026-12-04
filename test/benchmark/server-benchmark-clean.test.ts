import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { serial } from '../../src/benchmark/drafts.js';
import { registerBenchmarkCleanRoutes } from '../../src/server-benchmark-clean.js';
import type { CleanExperimentAnswer, CleanExperimentScope, Experiment } from '../../src/types.js';
import { fakeLog } from '../fakes.js';
import { experiment, mainConfig, run, stateWith, until } from './fixtures.js';

const E = '/benchmark/experiments';
const DONE: CleanExperimentAnswer = { cleaned: ['aaaa1'], skipped: [], failed: [] };

interface Harness { base: string; scopes: CleanExperimentScope[]; lines: string[]; started: () => number }

// The two routes alone on a bare express app, over one experiment with one finished run; clean is the fake the test hands in
async function harness(t: TestContext, clean: (e: Experiment) => Promise<CleanExperimentAnswer> = async () => DONE): Promise<Harness> {
  const state = stateWith(experiment({ status: 'done', rounds: [{ n: 1, runs: [run('aaaa1', { status: 'done' })] }] }));
  const config = mainConfig();
  const scopes: CleanExperimentScope[] = [];
  let started = 0;
  const { log, lines } = fakeLog();
  const app = express();
  registerBenchmarkCleanRoutes(app, {
    requireLive: () => ({ runtime: { config }, state }), queue: serial(), log,
    leftovers: async (e) => (e.id === 'exp-1' ? [{ token: 'aaaa1', activities: 2 }] : []),
    clean: async (e, scope) => { started += 1; scopes.push(scope); return clean(e); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, scopes, lines, started: () => started };
}

const call = async (h: Harness, method: string, path: string): Promise<[number, unknown]> => {
  const res = await fetch(`${h.base}${path}`, { method });
  return [res.status, await res.json()];
};

test('GET …/leftovers answers the finished runs that hold activities; an unknown or malformed id is a 404 (#1110)', async (t) => {
  const h = await harness(t);
  assert.deepEqual(await call(h, 'GET', `${E}/exp-1/leftovers`), [200, { runs: [{ token: 'aaaa1', activities: 2 }] }]);
  assert.deepEqual(await call(h, 'GET', `${E}/nope1/leftovers`), [404, { error: 'unknown_experiment', message: 'no experiment nope1' }]);
  assert.deepEqual((await call(h, 'GET', `${E}/Bad%20Id/leftovers`))[0], 404);
});

test("POST …/clean answers the cleanup with the config's clean up experiment scope; an unknown experiment is a 404 that cleans nothing (#1110)", async (t) => {
  const h = await harness(t);
  assert.deepEqual(await call(h, 'POST', `${E}/exp-1/clean`), [200, DONE]);
  assert.deepEqual(h.scopes, [mainConfig().cleanExperiment]);
  assert.deepEqual(await call(h, 'POST', `${E}/nope1/clean`), [404, { error: 'unknown_experiment', message: 'no experiment nope1' }]);
  assert.equal(h.started(), 1);
});

test('a second POST …/clean of the same experiment is a 409 while the first runs, and passes once it answered (#1110)', async (t) => {
  let finish: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const h = await harness(t, async () => { await gate; return DONE; });
  const first = call(h, 'POST', `${E}/exp-1/clean`);
  await until(() => h.started() === 1);
  assert.deepEqual(await call(h, 'POST', `${E}/exp-1/clean`), [409, { error: 'cleaning', message: 'a cleanup of this experiment is running' }]);
  finish();
  assert.deepEqual(await first, [200, DONE]);
  assert.deepEqual((await call(h, 'POST', `${E}/exp-1/clean`))[0], 200);
});

test('a cleanup that throws answers 500 io and logs the experiment and the error code, never its message (#1110)', async (t) => {
  const h = await harness(t, async () => { throw Object.assign(new Error('/somewhere/secret'), { code: 'EACCES' }); });
  assert.deepEqual((await call(h, 'POST', `${E}/exp-1/clean`))[0], 500);
  assert.deepEqual(h.lines, ['ERROR benchmark: clean exp-1 failed: EACCES']);
});
