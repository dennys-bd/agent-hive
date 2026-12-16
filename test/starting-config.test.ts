import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { configFrom } from '../src/settings-save.js';
import { STARTING_FLOW, startingConfig } from '../src/starting-config.js';
import { END, type SettingsInfo, type Stage, type Transition } from '../src/types.js';
import { draftFrom, toSettingsBody } from '../src/ui/lib/settings-form.js';
import { tempDir } from './temp-dir.js';

test('startingConfig passes the parser as it is: no workspace, no source, no auth, tasks created in the Hive, one flow (#657)', () => {
  const config = startingConfig();
  assert.deepEqual(parseConfig(config), config);
  assert.deepEqual([config.comb.workspaces, config.comb.sources, config.comb.commands, 'auth' in config], [[], [], [], false]);
  assert.deepEqual([config.comb.hiveSource, config.comb.createIn, config.comb.prefix], [true, 'hive', 'HIVE']);
  assert.deepEqual(config.comb.flows.map((f) => f.name), [STARTING_FLOW]);
});

test('delivery runs Spec, Plan, Dev, CI, In Review and Done, each as the spec table says, every stage on the default agent (#657)', () => {
  const [flow] = startingConfig().comb.flows;
  assert.deepEqual(flow.stages, [
    { name: 'Spec', from: {}, prompt: '/hive:new-spec {title}\n\n{body}', verdicts: ['bounded', 'plan'] },
    { name: 'Plan', from: {}, prompt: '/hive:new-plan {result.spec}', session: 'continue' },
    { name: 'Dev', from: {}, prompt: '/hive:new-build', session: 'continue' },
    { name: 'CI', from: {}, action: 'waitForCi', ciChecks: 'required', rerunOnce: false, timeout: '15m' },
    { name: 'In Review', from: {}, approval: true },
    { name: 'Done', from: {}, action: 'deleteActivity', after: '12h' },
  ]);
});

test('delivery routes Spec by its verdicts, sends a failed CI back to Dev twice in Dev\'s session, and ends after Done (#657)', () => {
  const [flow] = startingConfig().comb.flows;
  assert.deepEqual(flow.transitions, [
    { from: 'Spec', to: 'Plan', when: 'verdict', verdict: 'plan' },
    { from: 'Spec', to: 'Dev', when: 'verdict', verdict: 'bounded' },
    { from: 'Plan', to: 'Dev', when: 'done' },
    { from: 'Dev', to: 'CI', when: 'done' },
    { from: 'CI', to: 'In Review', when: 'verdict', verdict: 'passed' },
    { from: 'CI', to: 'Dev', when: 'verdict', verdict: 'failed', prompt: 'CI failed, verify and fix it\n\n{verdict}', maxTries: 2, session: { continueOf: 'Dev' } },
    { from: 'In Review', to: 'Done', when: 'approved' },
    { from: 'In Review', to: 'Dev', when: 'feedback', session: { continueOf: 'Dev' } },
    { from: 'Done', to: END, when: 'done' },
  ]);
});

test('the text the boot writes parses back to the same config on darwin, linux and win32, whose shortcuts and MCP paths parse per platform (#657)', () => {
  const text = JSON.stringify(startingConfig(), null, 2);
  for (const platform of ['darwin', 'linux', 'win32'] as const) assert.deepEqual(parseConfig(JSON.parse(text), platform), startingConfig(), platform);
});

test('a Settings form opened on startingConfig saves it back with its CI and In Review stages as waits (#1187) and nothing else changed, the language it always sends aside, so the two cannot drift (#657)', async (t) => {
  const home = await tempDir(t, 'starting-'); // no hive.config.json in it: configFrom reads the body alone, as a first save does
  const start = startingConfig();
  const info: SettingsInfo = { configured: true, home, config: start, language: 'en', tools: [], agents: [] };
  const { language, ...saved } = await configFrom(home, toSettingsBody(draftFrom(info)));
  assert.equal(language, 'en');
  const [flow] = start.comb.flows;
  const [spec, plan, dev, , , done] = flow.stages;
  const [toPlan, toDev, planned, toCi, , , , feedback, end] = flow.transitions;
  const stages: Stage[] = [
    spec, plan, dev, { name: 'CI', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'required', rerunOnce: false, timeout: '15m' },
    { name: 'In Review', from: {}, action: 'wait', conditions: ['approval'] }, done,
  ];
  const transitions: Transition[] = [
    toPlan, toDev, planned, toCi, { from: 'CI', to: 'In Review', when: 'passed' },
    { from: 'CI', to: 'Dev', when: 'ciFailed', prompt: 'CI failed, verify and fix it\n\n{result.ci.output}', maxTries: 2, session: { continueOf: 'Dev' } },
    { from: 'In Review', to: 'Done', when: 'passed' }, feedback, end,
  ];
  assert.deepEqual(saved, { ...start, comb: { ...start.comb, flows: [{ ...flow, stages, transitions }] } });
});
