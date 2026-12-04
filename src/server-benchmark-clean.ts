// The experiment's clean up (#1110, api.benchmark.clean): GET …/leftovers counts what its finished runs left, read from their homes; POST …/clean
// deletes it through each run's own Hive (benchmark/clean.ts). Mounted from registerBenchmarkRoutes. The cleanup runs on the routes' queue, and
// a second one of the same experiment is refused while the first is queued or running, so a second click never boots a run twice.
import type { Express, Request, Response } from 'express';
import { BENCHMARK_IO_MESSAGE, errorCode, type Queue } from './benchmark/drafts.js';
import type { Logger } from './log.js';
import { type CleanExperimentAnswer, type CleanExperimentScope, type Config, EXPERIMENT_ID, type Experiment, type ExperimentLeftover, type State } from './types.js';

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const E = '/benchmark/experiments';

export interface BenchmarkCleanDeps {
  requireLive(res: Response): { runtime: { config: Config }; state: State } | undefined;
  queue: Queue; // the benchmark routes' own: no write of the experiment interleaves with its cleanup
  log: Pick<Logger, 'error'>;
  leftovers(experiment: Experiment): Promise<ExperimentLeftover[]>;
  clean(experiment: Experiment, scope: CleanExperimentScope): Promise<CleanExperimentAnswer>;
}

const fail = (res: Response, status: number, error: string, message: string): void => void res.status(status).json({ error, message });

// The id is checked before the lookup, as every benchmark route file does; an unknown or malformed one answers 404
function found(state: State, req: Request, res: Response): Experiment | undefined {
  const id = String(req.params.id);
  const experiment = EXPERIMENT_ID.test(id) ? state.benchmark.experiments.find((e) => e.id === id) : undefined;
  if (experiment === undefined) fail(res, HTTP_NOT_FOUND, 'unknown_experiment', `no experiment ${id}`);
  return experiment;
}

// A per-run failure is in the answer, never a 500 (decision 8); only a cleanup that throws as a whole is one, its code in hive.log
async function clean(deps: BenchmarkCleanDeps, req: Request, res: Response): Promise<void> {
  const live = deps.requireLive(res);
  const experiment = live && found(live.state, req, res);
  if (live === undefined || experiment === undefined) return;
  try {
    res.json(await deps.clean(experiment, live.runtime.config.cleanExperiment));
  } catch (err) {
    deps.log.error(`benchmark: clean ${experiment.id} failed: ${errorCode(err)}`);
    fail(res, HTTP_SERVER_ERROR, 'io', BENCHMARK_IO_MESSAGE);
  }
}

/** GET …/leftovers and POST …/clean (#1110), behind the server's host, secret and x-hive-ui gates as every benchmark route. */
export function registerBenchmarkCleanRoutes(app: Express, deps: BenchmarkCleanDeps): void {
  const cleaning = new Set<string>(); // the experiments whose cleanup is queued or running
  app.get(`${E}/:id/leftovers`, async (req: Request, res: Response) => {
    const live = deps.requireLive(res);
    const experiment = live && found(live.state, req, res);
    if (experiment !== undefined) res.json({ runs: await deps.leftovers(experiment) });
  });
  app.post(`${E}/:id/clean`, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (cleaning.has(id)) return fail(res, HTTP_CONFLICT, 'cleaning', 'a cleanup of this experiment is running');
    cleaning.add(id);
    try {
      await deps.queue(() => clean(deps, req, res));
    } finally {
      cleaning.delete(id);
    }
  });
}
