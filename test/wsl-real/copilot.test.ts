// The real Copilot in the real distro (#1332): a stage runs it from the Hive's start to its hive_done, against a model server of the test's
// own. CI has no GitHub login, so a script stands in for the distro's gh and a fake fetch for GitHub's check; both ask what the Hive asks.
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountEnv } from '../../src/account-env.js';
import { copilotAccountEnv } from '../../src/agents/copilot-account.js';
import type { RecordInput } from '../../src/facts.js';
import type { ServerDeps } from '../../src/server.js';
import { WSL_MACHINE_PREFIX } from '../../src/types.js';
import { wslVersionOf } from '../../src/wsl/wsl-version.js';
import { hiveFetch } from '../secret-client.js';
import { fakeModel } from './fake-model.js';
import { bootHive, distroWorkspace } from './hive-rig.js';
import { DISTRO, homeOf, realWsl, stdoutOf, within } from './real-wsl.js';

const RUN_MS = 200_000; // the plugin's copies, the worktree, the setup, then Copilot's own start; under test-wsl.mjs's 300 s
const LOG_TAIL = 60;
const EXECUTABLE = 0o755;
const NO_WSL_1 = 'Copilot was not tried on WSL 1, and the lane installs it on WSL 2 only (#1332)';
const LOGIN = 'lane';

// As the user's own Copilot leaves the file, its two comment lines included
const configFor = (trusted: readonly string[]): string => `// This file is managed by the CLI\n// Do not edit it by hand\n${JSON.stringify({ trustedFolders: trusted }, null, 2)}\n`;
// gh auth token, then gh api user
const ghScript = (token: string): string => `#!/bin/sh\ncase "$1" in auth) echo '${token}' ;; api) echo '${LOGIN}' ;; *) exit 1 ;; esac\n`;

// The server's seam: Copilot's real check on the gh it was given, which must be the distro's, then the model of the test in GitHub's place
function laneAccount(token: string, port: number): NonNullable<ServerDeps['accountEnv']> {
  const provider = { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${port}/v1`, COPILOT_MODEL: 'gpt-fake' };
  const github = (async (_url: string | URL | Request, init?: RequestInit) => {
    const isDistros = new Headers(init?.headers).get('authorization') === `Bearer ${token}`;
    return new Response(JSON.stringify({ login: isDistros ? LOGIN : 'someone-else', quota_snapshots: { chat: { unlimited: true } } }));
  }) as typeof fetch;
  return async (run, deps) => {
    if (run.agent !== 'copilot') return accountEnv(run, deps);
    const { env } = await copilotAccountEnv({ credentials: deps.credentials, machineGithub: deps.machineGithub }, { fetch: github });
    return { env: { ...env, ...provider }, accounts: {} };
  };
}

test('a stage of a WSL workspace runs the distro\'s Copilot to its hive_done on the distro\'s gh login, and Settings reads its trusted folders (#1332)', async (t) => {
  const rig = realWsl(t);
  const { machine } = rig;
  const kernel = await stdoutOf(machine, 'cat', ['/proc/sys/kernel/osrelease']);
  if (wslVersionOf(() => kernel) === 1) return t.skip(NO_WSL_1);
  const repo = await distroWorkspace(rig);
  const model = await fakeModel(t, machine, repo);
  const home = await homeOf(machine);
  const copilotHome = machine.paths.join(home, '.copilot');
  const config = machine.paths.join(copilotHome, 'config.json');
  // The whole folder goes after the test, so one with anything of somebody's is refused. `copilot --version`, which the lane runs, makes its logs
  const held = (await machine.fs.readdir(copilotHome).catch(() => [])).filter((name) => name !== 'logs');
  assert.deepEqual(held, [], `${copilotHome} is somebody's: run the lane on a distro of its own`);
  rig.removeAfter(copilotHome);
  await machine.fs.mkdir(copilotHome, { recursive: true });
  await machine.fs.writeFile(config, configFor([repo]));
  const token = `lane-${randomUUID()}`;
  const gh = machine.paths.join(home, '.local', 'bin', 'gh');
  await assert.rejects(machine.fs.stat(gh), { code: 'ENOENT' }, `${gh} is already there: run the lane on a distro of its own`);
  rig.removeAfter(gh);
  await machine.fs.writeFile(gh, ghScript(token));
  await machine.fs.chmod(gh, EXECUTABLE);

  const settings = { defaultAgent: 'copilot' as const, agentEnabled: { claude: true, codex: true, copilot: true } };
  const hive = await bootHive(t, repo, settings, { accountEnv: laneAccount(token, model.port) });
  const explain = (): string => [...hive.lines.slice(-LOG_TAIL), model.text()].join('\n');
  const recorded = (matches: (record: RecordInput) => boolean): RecordInput | undefined => hive.records.find(matches);
  await within(RUN_MS, async () => recorded((r) => r.event === 'stage.ended') !== undefined, 'the stage\'s end', explain);

  const ended = recorded((r) => r.event === 'stage.ended');
  assert.ok(ended?.event === 'stage.ended');
  assert.deepEqual([ended.outcome, ended.agent], ['done', 'copilot'], explain());
  assert.ok(recorded((r) => r.event === 'run.started') !== undefined, `no SessionStart hook reached the Hive\n${explain()}`);
  assert.ok(recorded((r) => r.event === 'mcp.call' && r.tool === 'hive_done' && r.outcome === 'ok') !== undefined, explain());
  assert.ok(model.requests().some((r) => r.hasBuildSkill), `the plugin copy gives it no skill\n${explain()}`);
  assert.ok(model.requests().some((r) => r.hasOutput), 'hive_done\'s answer went back to the model');
  assert.ok(hive.lines.every((line) => !line.includes(token)), 'no log line holds the token');

  const uncovered = async (): Promise<unknown> => (await hiveFetch(`${hive.base}/settings/copilot-trust`)).json();
  assert.deepEqual(await uncovered(), { uncovered: [] });
  await machine.fs.writeFile(config, configFor([]));
  assert.deepEqual(await uncovered(), { uncovered: [{ machine: `${WSL_MACHINE_PREFIX}${DISTRO}`, path: repo }] });
});
