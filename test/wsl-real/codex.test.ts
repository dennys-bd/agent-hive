// The real Codex in the real distro (#1331): a stage runs it from the Hive's start to its hive_done, against a model server of the test's own.
// Its login check is real too: `codex login status` says logged out, and the provider in config.toml is what lets the run start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RecordInput } from '../../src/facts.js';
import { wslVersionOf } from '../../src/wsl/wsl-version.js';
import { fakeModel } from './fake-model.js';
import { bootHive, distroWorkspace } from './hive-rig.js';
import { homeOf, realWsl, stdoutOf, within } from './real-wsl.js';

const RUN_MS = 200_000; // the plugin's copies, the worktree, the setup, then Codex's own start; under test-wsl.mjs's 300 s
const LOG_TAIL = 60;
const CONFIG_MAX = 64 * 1024;
const NO_WSL_1 = 'Codex does not support WSL 1 since 0.115: its Linux sandbox needs WSL 2 (https://developers.openai.com/codex/windows)';

const configFor = (port: number): string => [
  'model = "gpt-fake"', 'model_provider = "lane"', '', '[model_providers.lane]', 'name = "lane"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', '',
].join('\n');

test('a stage of a WSL workspace runs the distro\'s Codex to its hive_done, and its config.toml gains nothing of the Hive\'s (#1331)', async (t) => {
  const rig = realWsl(t);
  const { machine } = rig;
  const kernel = await stdoutOf(machine, 'cat', ['/proc/sys/kernel/osrelease']);
  if (wslVersionOf(() => kernel) === 1) return t.skip(NO_WSL_1);
  const repo = await distroWorkspace(rig);
  const model = await fakeModel(t, machine, repo);
  const codexHome = machine.paths.join(await homeOf(machine), '.codex');
  const config = machine.paths.join(codexHome, 'config.toml');
  // The whole folder goes after the test, so one with somebody's login or config is refused. The folder alone says nothing: `codex --version` makes it
  for (const path of [config, machine.paths.join(codexHome, 'auth.json')]) {
    await assert.rejects(machine.fs.stat(path), { code: 'ENOENT' }, `${path} is already there: run the lane on a distro of its own`);
  }
  rig.removeAfter(codexHome);
  await machine.fs.mkdir(codexHome, { recursive: true });
  await machine.fs.writeFile(config, configFor(model.port));

  const hive = await bootHive(t, repo, { defaultAgent: 'codex' });
  const explain = (): string => [...hive.lines.slice(-LOG_TAIL), model.text()].join('\n');
  const recorded = (matches: (record: RecordInput) => boolean): RecordInput | undefined => hive.records.find(matches);
  await within(RUN_MS, async () => recorded((r) => r.event === 'stage.ended') !== undefined, 'the stage\'s end', explain);

  const ended = recorded((r) => r.event === 'stage.ended');
  assert.ok(ended?.event === 'stage.ended');
  assert.deepEqual([ended.outcome, ended.agent], ['done', 'codex'], explain());
  assert.ok(recorded((r) => r.event === 'run.started') !== undefined, `no SessionStart hook reached the Hive\n${explain()}`);
  assert.ok(recorded((r) => r.event === 'mcp.call' && r.tool === 'hive_done' && r.outcome === 'ok') !== undefined, explain());
  assert.equal(model.requests()[0]?.hasBuildSkill, true, 'the plugin copy in the distro\'s Codex home gives it the skills');
  assert.ok(model.requests().some((r) => r.hasOutput), 'hive_done\'s answer went back to the model');

  // Codex writes a [tui] key of its own, so the file is not compared whole
  const text = await machine.fs.readFile(config, { maxBytes: CONFIG_MAX, encoding: 'utf8' });
  assert.doesNotMatch(text, /^[ \t]*\[*[ \t]*"?(plugins|hooks|agents|projects|mcp_servers)\b/m);
});
