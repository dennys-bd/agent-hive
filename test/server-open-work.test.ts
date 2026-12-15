import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { initialState } from '../src/orchestrator.js';
import { createServer, type ServerDeps } from '../src/server.js';
import { createSources } from '../src/source.js';
import type { Experiment, OpenWork } from '../src/types.js';
import { experiment, run } from './benchmark/fixtures.js';
import { combConfig, fakeLog, fakeSourceFactory, fakeSpawn, GITHUB_ENTRY, tempHive, WORKSPACE, withToplevel } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';

// GET /ptys names the experiments a Quit interrupts (#1201): what is live is in the benchmark's services, not in the state

const SKILLS: Experiment = experiment({ blindness: { on: false, forbiddenWords: [] } });
const BENCH = '/benchmark/experiments/exp-1';

interface Hive { post(path: string): Promise<number>; experiments(): Promise<string[]> }

// A live Hive holding `exp`, whose evaluation and loop wait on `held` until the test ends
async function hive(t: TestContext, exp: Experiment): Promise<Hive> {
  const { home, repo } = await tempHive(t);
  await mkdir(join(home, 'benchmark', exp.id), { recursive: true }); // where the loop writes its lock
  const { factory } = fakeSourceFactory();
  const config = parseConfig(combConfig({ sources: [GITHUB_ENTRY], path: repo }));
  let release = (): void => undefined;
  const held = new Promise<undefined>((resolve) => { release = () => resolve(undefined); });
  // Released, the loop ends at its preparation: going on would reach the real prepareRun
  const prepareExperiment = async (): Promise<never> => { await held; throw new Error('the test is over'); };
  const benchmarkSeams: ServerDeps['benchmarkSeams'] = { evaluateRun: () => held, io: { prepareExperiment } };
  const server = createServer({
    secret: SECRET, home, log: fakeLog().log, sourceFactory: factory, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })), benchmarkSeams,
    runtime: { config, sources: createSources(config, factory) }, state: { ...initialState(0), signal: 'red', workspaces: [WORKSPACE], benchmark: { experiments: [exp] } },
  });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(async () => {
    const closing = server.close(); // before the release: close() waits for both, up to a bound
    release();
    await closing;
  });
  return {
    post: async (path) => (await hiveFetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: '{}' })).status,
    experiments: async () => ((await (await hiveFetch(`${base}/ptys`)).json()) as { stops: OpenWork }).stops.experiments,
  };
}

test('GET /ptys names an experiment once its loop runs, with no session open (#1201)', async (t) => {
  const { post, experiments } = await hive(t, SKILLS);
  assert.deepEqual(await experiments(), [], 'a draft: nothing to interrupt');
  assert.equal(await post(`${BENCH}/run`), 202);
  assert.deepEqual(await experiments(), ['Skills']);
});

test('GET /ptys names a done experiment while a run of it is evaluated by hand (#1201)', async (t) => {
  const { post, experiments } = await hive(t, { ...SKILLS, status: 'done', rounds: [{ n: 1, runs: [run('aaaa1', { status: 'done' })] }] });
  assert.deepEqual(await experiments(), []);
  assert.equal(await post(`${BENCH}/runs/aaaa1/evaluate`), 202);
  assert.deepEqual(await experiments(), ['Skills']);
});

test('GET /ptys leaves out a sleeping experiment an earlier restart left with no loop (#1201)', async (t) => {
  const { experiments } = await hive(t, { ...SKILLS, status: 'sleeping' });
  assert.deepEqual(await experiments(), []);
});
