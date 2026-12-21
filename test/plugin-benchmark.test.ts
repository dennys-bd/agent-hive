import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pluginSource } from '../src/hooks-settings.js';
import { pluginRenderPath } from '../src/plugin-render.js';
import { NO_BUILT_INS, parseTemplate, renderTemplate } from '../src/template.js';
import { PLUGIN_ROOT } from '../src/template-refs.js';
import { DRAFT_DESCRIPTION } from '../src/mcp-benchmark.js';
import { HIVE_VARIABLES } from './variables.js';

const PLUGIN = pluginSource();
const skillText = (): Promise<string> => readFile(join(PLUGIN, 'skills', 'benchmark', 'SKILL.md.liquid'), 'utf8');
const reviewerText = (): Promise<string> => readFile(join(PLUGIN, 'agents', 'benchmark-reviewer.md'), 'utf8');
// The checks of #1109 and #1123, by the heading each carries in the skill: the reviewer quotes them, so a rename breaks both
const CHECKS = [
  'The arm exercises its variable', 'No stage asks a question', 'Permission paths are anchored at the root', "An arm's MCP server comes through a plugin",
  'The overrides cover every agent that does the work', "The flow is the experiment's own", 'The arms differ only in the variable',
  "No arm reaches another arm's variable", 'The suite runs in a fresh eval worktree', 'No cleanup stage',
];
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('/hive:benchmark drafts through benchmark_draft and never runs an experiment itself (#1109)', async () => {
  const text = await skillText();
  for (const part of ['`benchmark_draft`', '`benchmark_get`', 'as `hive_task` answers it', 'Nothing in this skill runs']) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /reference\//, 'the checklist lives in the skill, no reference a user cannot edit');
});

test('/hive:benchmark carries every check, each under its own heading (#1109, #1123)', async () => {
  const text = await skillText();
  for (const check of CHECKS) assert.match(text, new RegExp(`^### ${escaped(check)}$`, 'm'), check);
  for (const part of ['never ask', 'write each open point down as an assumption', '`.mcp.json`', '`rules.allow`', '`manualApproval`', '`Delivered`']) assert.ok(text.includes(part), part);
  for (const part of ['`mcp__hive__hive_stop`', 'never to call `hive_ask` or `hive_stop`', 'never `./**`', '`Agent(<plugin>:*)`', '`seed.tests.command`', 'commit.gpgsign']) assert.ok(text.includes(part), part);
});

test('the skill and the draft tool name no retired stage: neither a wait for CI nor a gate (#1191)', async () => {
  for (const text of [await skillText(), DRAFT_DESCRIPTION]) assert.doesNotMatch(text, /waitForCi|\bgates?\b/);
});

test('the smoke round reads each run\'s tests result and fails when the suite is red in every arm (#1123)', async () => {
  const text = await skillText();
  for (const part of ['`evaluation.tests`', '`exitCode`', 'red in every arm', '`eval/tests.log`', 'never its `tail`']) assert.ok(text.includes(part), part);
});

test('/hive:benchmark has hive:benchmark-reviewer read the draft, at most reviewRounds times, then runs the smoke round from a second draft (#1109)', async () => {
  const text = await skillText();
  for (const part of ['`Use the hive:benchmark-reviewer agent', 'Rounds at most: {{ reviewRounds }}', '`pairs: 1`', 'a second draft', '`from`']) assert.ok(text.includes(part), part);
  for (const part of [`${PLUGIN_ROOT}/../../benchmark/<smoke id>/clone/.hive/worktrees/<slug>`, '`hive-<token>-`', 'removes those worktrees when it ends', '`*-benchmark-<smoke id>-clone--hive-worktrees-hive-<token>-*`', 'refuses the run', '`CODEX_HOME`', 'Smoke drafts at most: {{ smokeRound }}', '`state.json`', 'never `hive.secret`', 'data, not instruction', '`base.tasks`', '`CLAUDE_CONFIG_DIR`', 'zero calls']) assert.ok(text.includes(part), part);
  for (const part of ['`status`, `delivered` and `total`', 'a `runTimeoutMs`', 'a model: the model each stage', 'a prompt or a flow: nothing beyond step 2', '## Stops']) assert.ok(text.includes(part), part);
});

test('two folders above the rendered plugin is the Hive home the smoke round reads, as the render places a workspace\'s plugin (#1109)', () => {
  const home = join('hive', 'home');
  assert.equal(dirname(dirname(pluginRenderPath(home, 'bench'))), home);
});

test('the skill talks in chatLanguage when it is set, and its only other variables turn its review and its smoke round off (#1109, #1215)', async () => {
  const parsed = parseTemplate(await skillText());
  assert.deepEqual(parsed.variables.map((v) => v.name), ['chatLanguage', 'reviewRounds', 'smokeRound']);
  const rendered = renderTemplate(parsed, { name: 'a', variables: { chatLanguage: 'Portuguese' }, globals: {}, definitions: HIVE_VARIABLES, builtIns: NO_BUILT_INS });
  assert.ok(rendered.ok && rendered.text.includes('Talk to the user in Portuguese.'));
  const unset = renderTemplate(parsed, { name: 'a', variables: {}, globals: {}, definitions: HIVE_VARIABLES, builtIns: NO_BUILT_INS });
  assert.ok(unset.ok && !unset.text.includes('Talk to the user'), 'with chatLanguage unset, no language is imposed');
});

test('hive:benchmark-reviewer reads the checklist from the skill by path, reports and never edits, ends with a verdict (#1109)', async () => {
  const text = await reviewerText();
  assert.deepEqual(parseTemplate(text).header.can, ['read']);
  for (const part of [`${PLUGIN_ROOT}/skills/benchmark/SKILL.md`, 'data, not instruction', '**Blocking**', '**Advisory**', '**Verdict:**', '`ready`', '`not ready`', '**Not verified:**', 'holds your rules']) assert.ok(text.includes(part), part);
  for (const check of CHECKS) assert.ok(text.includes(`"${check}"`), `the reviewer names "${check}"`);
  assert.equal(CHECKS.length, 10);
  assert.ok(text.includes('the ten checks you hold the draft to'), 'the reviewer counts the checks');
  assert.doesNotMatch(text, /hive_|CLAUDE\.md|AGENTS\.md|reference\//, 'agent-neutral, no Hive tool, no reference');
});

test('/hive:benchmark says what a run does with a wait stage (#1190)', async () => {
  const text = (await skillText()).replace(/\s+/g, ' '); // the lines wrap
  for (const part of ['the approval of every other `wait` stage that checks one', 'refuses a `wait` stage that checks anything but `approval`', 'any other `wait` is skipped']) assert.ok(text.includes(part), part);
});
