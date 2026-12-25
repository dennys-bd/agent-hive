import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readDaemonSecret } from '../src/daemon-files.js';
import { createGithubAccount, type GithubAccount } from '../src/github-account.js';
import { NO_GH_TOKEN_MESSAGE } from '../src/github-token.js';
import { type BootedHive, bootHive } from '../src/hive.js';
import { initialState } from '../src/orchestrator.js';
import { openReadModel, READ_MODEL_FILE } from '../src/read-model/db.js';
import { SECRET_HEADER } from '../src/secret.js';
import { saveState } from '../src/state-store.js';
import type { Exec, Source, SourceSpec, Stage, Task } from '../src/types.js';
import { fakeMachine, fakeWsl, wslMachines } from './fake-machine.js';
import { combConfig, fakeSourceFactory, GITHUB_ENTRY, SOURCE, tempHive, workspacesAt } from './fakes.js';
import { fixedDetected } from './fixtures/detected.js';
import { savedActivityId, withWork } from './fixtures/work.js';
import { type FakeGh, fakeGh, HEAD, onDistro, PR, PR_SOURCE, seedPr } from './pr-server.js';

// A Windows with neither gh nor git (#1329): the one workspace is on wsl:X, and its gh is the only login there is.
const TOKEN = `test-${randomUUID()}`; // built at runtime: no token in a fixture
const STAGES: Stage[] = [
  { name: 'fila', from: { [SOURCE]: ['Ready'] }, prompt: 'Task {id}' },
  { name: 'ci', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'all', rerunOnce: true },
  { name: 'review', from: {} },
];
const FAILED = {
  baseRef: { refUpdateRule: null }, repository: { viewerPermission: 'WRITE' },
  headCommit: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{
    __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE',
    detailsUrl: 'https://github.com/acme/app/actions/runs/11/job/1', checkSuite: { workflowRun: { databaseId: 11 } },
  }] } } } }] },
};
const noTool: Exec = async (file) => {
  if (file === 'gh' || file === 'git') throw Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' });
  return { stdout: '' };
};
const loggedOut = (): GithubAccount => createGithubAccount({
  machine: { login: async () => '', token: async () => { throw new Error(NO_GH_TOKEN_MESSAGE); }, invalidate: () => undefined }, credentials: async () => ({}),
});
// The distro's gh beside its login: `token` is what gh auth token prints, '' while it is logged out
const loggedIn = (gh: FakeGh, token: () => string): Exec => {
  const run = onDistro(gh);
  return async (file, args, opts) => {
    if (file === 'gh' && args[0] === 'auth') return { stdout: `${token()}\n` };
    if (file === 'gh' && args[1] === 'user') return { stdout: 'ana\n' };
    return run(file, args, opts);
  };
};
// GitHub over HTTP: every REST read is unchanged and GraphQL is offline; only the test's own calls to the server go through
function githubUnchanged(t: TestContext): void {
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('http://127.0.0.1:')) return real(input, init);
    if ((init?.method ?? 'GET') === 'GET') return new Response(null, { status: 304 });
    throw new TypeError('fetch failed');
  });
}

interface Booted extends BootedHive { home: string; read: string[] }
// bootHive over a workspace on `machine`, and a GitHub source that resolves with the account's token, as the real one does
async function boot(t: TestContext, machine: string, exec: Exec, prepare: (home: string) => Promise<void> = async () => undefined): Promise<Booted> {
  githubUnchanged(t);
  const { home, repo } = await tempHive(t);
  const path = machine === 'local' ? repo : '/home/u/hive';
  const workspaces = workspacesAt(path).map((workspace) => ({ ...workspace, machine }));
  const transitions = [{ from: 'ci', to: 'review', when: 'passed' }];
  await writeFile(join(home, 'hive.config.json'), JSON.stringify(combConfig({ sources: [GITHUB_ENTRY], stages: STAGES, transitions, workspaces })));
  await prepare(home);
  const read: string[] = [];
  const account = loggedOut();
  const sourceFactory = (spec: SourceSpec): Source => {
    const fake = fakeSourceFactory().factory(spec);
    return { ...fake, resolveFields: async () => { read.push(await account.selected.token()); await fake.resolveFields(); } };
  };
  const hive = await bootHive(home, {
    detected: fixedDetected([]), exec: noTool, githubAccount: account, sourceFactory,
    machines: wslMachines(fakeMachine({ exec: noTool }), { X: fakeWsl('X', { exec }) }),
  });
  t.after(() => hive.server.close());
  return { ...hive, home, read };
}

test('a GitHub source beside a WSL workspace boots in hive mode with no login anywhere, and the poll after the distro\'s login resolves it (#1329)', async (t) => {
  let token = '';
  const { server, read } = await boot(t, 'wsl:X', loggedIn(fakeGh(), () => token));
  assert.ok(server.getState() !== undefined, 'hive mode, not setup');
  assert.equal(server.getState()?.syncs[SOURCE]?.error, NO_GH_TOKEN_MESSAGE);
  token = TOKEN;
  await server.poll();
  assert.equal(server.getState()?.syncs[SOURCE]?.error, undefined);
  assert.deepEqual(server.getState()?.tasks.map((task) => task.item.title), ['from Ready']);
  assert.deepEqual(read, [TOKEN]);
});

test('the same boot with only a local workspace reopens Settings with the reason, as before (#1329)', async (t) => {
  const { server } = await boot(t, 'local', noTool);
  assert.equal(server.getState(), undefined);
});

test('with no gh and no git on the host, the board loads, the PR page and its changes are read, and a failed CI is re-run, all by the distro (#1329)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] }); // before the boot: the CI reader's timer is ticked here
  const gh = fakeGh();
  gh.ci = FAILED;
  const { server, port, home } = await boot(t, 'wsl:X', loggedIn(gh, () => TOKEN), async (dir) => {
    const task: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Task 1', body: '', url: '' }, stage: 'ci', boardColumn: '', auto: true, created: true, workspace: 'hive' };
    const work = { id: savedActivityId(1), workspace: 'hive', slug: 'hive-1-task-1', machine: 'wsl:X' }; // the boot's poll starts its wait
    await saveState(dir, withWork({ ...initialState(0), localCount: 1, tasks: [task] }, 'local:1', work, { prs: [{ url: PR, state: 'open' }] }));
    const { db } = await openReadModel(join(dir, READ_MODEL_FILE));
    db.setRepo({ source: PR_SOURCE, repository: 'acme/app', url: 'https://github.com/acme/app', canPush: true, issuesEnabled: true, forkParent: null, pushedAt: null, methods: ['merge'] });
    seedPr(db, 7);
    db.close();
  });
  assert.deepEqual(server.getState()?.tasks.map((task) => task.item.title).sort(), ['Task 1', 'from Ready']);
  const page = `http://127.0.0.1:${port}/repositories/github.com/acme%2Fapp/pulls/7`;
  const headers = { [SECRET_HEADER]: readDaemonSecret(home) ?? '' };
  assert.equal((await fetch(page, { headers })).status, 200);
  const changes = await fetch(`${page}/changes`, { headers });
  assert.deepEqual([changes.status, ((await changes.json()) as { head: string }).head], [200, HEAD]);
  const rerun = (): string[] | undefined => gh.calls.find((call) => call.args[0] === 'run')?.args;
  for (let i = 0; i < 200 && rerun() === undefined; i += 1) {
    t.mock.timers.tick(30_000);
    await sleep(5);
  }
  assert.deepEqual(rerun(), ['run', 'rerun', '11', '--failed', '-R', 'acme/app']);
});
