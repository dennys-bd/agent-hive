import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuth, parseConfig, parseSource, requireInt } from '../src/config.js';
import { failWith, isProblem, type Reason, ReasonError } from '../src/reason.js';
import type { ErrorTextKey, TextValues } from '../src/ui/error-texts.js';
import { parseAgentArgs } from '../src/config-agent-args.js';
import { parseBenchmarkPrIn } from '../src/config-benchmark-pr.js';
import { parseClickupSource } from '../src/config-clickup.js';
import { parseEpicDeleteActivity } from '../src/config-epics.js';
import { parseFlows } from '../src/config-flows.js';
import { parseJiraSource } from '../src/config-jira.js';
import { requireWorkspacePath } from '../src/config-machines.js';
import { parseNestedRepos } from '../src/config-nested.js';
import { refuseRetired } from '../src/config-stage-agent.js';
import { parseTransitions } from '../src/config-transitions.js';
import { parseDefinitions, parseVariables } from '../src/config-variables.js';
import { parseAccounts } from '../src/accounts-config.js';
import { parseEditorConfig } from '../src/editor-config.js';
import { parseMcp } from '../src/mcp-settings.js';
import { parseReviewer } from '../src/reviewer-config.js';
import { parseSignals } from '../src/signals-config.js';
import { parseFork } from '../src/fork.js';
import { parseTimeout } from '../src/run-commands.js';
import { parseShortcuts } from '../src/shortcuts.js';
import { parseSourceTaskProps } from '../src/task-props.js';
import { ACCOUNT_PROVIDERS, BENCHMARK_PR_IN } from '../src/types.js';

// One bad value per validator (#1321): the error carries its key and its values. The messages are the validators' own tests'
const reason = (key: ErrorTextKey, values?: TextValues): Reason => (values === undefined ? { kind: 'config', key } : { kind: 'config', key, values });

// A validator that returns its problem: thrown as config.ts throws it, so one loop checks both kinds
const returned = (value: object): void => {
  if (isProblem(value)) failWith(value);
};

const CASES: [what: string, run: () => unknown, reason: Reason][] = [
  ['config.ts', () => requireInt(-1, 'n'), reason('config.problem.nonNegativeInt', { field: 'n' })],
  ['config.ts, a list of values', () => parseAuth({}), reason('config.problem.requiredOneOf', { field: 'auth.github', values: 'cli, api' })],
  ['config.ts, a source', () => parseSource('x', 'source', []), reason('config.problem.object', { field: 'source' })],
  ['config.ts, no field', () => parseConfig('x'), reason('config.problem.root')],
  ['config.ts, a moved key', () => parseConfig({ board: 1 }), reason('config.problem.movedTo', { field: 'board', to: 'comb.board' })],
  ['config-agent-args.ts', () => parseAgentArgs({ nope: [] }), reason('config.problem.unknownAgent', { field: 'agentArgs', agent: 'nope' })],
  ['config-benchmark-pr.ts', () => parseBenchmarkPrIn(undefined, 'w'), reason('config.problem.oneOf', { field: 'w.benchmarkPrIn', values: BENCHMARK_PR_IN.join(', ') })],
  ['config-clickup.ts', () => parseClickupSource({}, 's', [], () => []), reason('config.problem.clickupId', { field: 's.team' })],
  ['config-epics.ts', () => parseEpicDeleteActivity({}, 's'), reason('config.problem.boolean', { field: 's.epicDeleteActivity' })],
  ['config-flows.ts', () => parseFlows({}, [], { stage: () => ({ name: 'x', from: {} }), sources: () => ({}) }), reason('config.problem.required', { field: 'comb.flows' })],
  ['config-jira.ts', () => parseJiraSource({}, 's', [], () => []), reason('config.problem.bareHost', { field: 's.site' })],
  ['config-machines.ts', () => requireWorkspacePath('x', 'local', 'w'), reason('config.problem.absolutePath', { field: 'w.path' })],
  ['config-nested.ts', () => parseNestedRepos({ nestedRepos: ['.hive/x'] }, 'w'), reason('config.problem.nestedInHive', { field: 'w.nestedRepos[0]' })],
  ['config-stage-agent.ts', () => refuseRetired({ action: 'waitForCi' }, 's'), reason('config.problem.waitForCiRetired', { field: 's.action' })],
  ['config-transitions.ts', () => parseTransitions(undefined, { field: 't', flow: 'f', stages: [], others: [] }, () => ({})), reason('config.problem.required', { field: 't' })],
  ['config-variables.ts', () => parseVariables(1, 'v'), reason('config.problem.variableValues', { field: 'v' })],
  ['run-commands.ts', () => parseTimeout('x', 't'), reason('config.problem.timeout', { field: 't' })],
  ['task-props.ts', () => parseSourceTaskProps(1, 'p', []), reason('config.problem.taskProps', { field: 'p' })],
  ['fork.ts', () => parseFork(1, 'f'), reason('config.problem.fork', { field: 'f' })],
  ['shortcuts.ts', () => parseShortcuts([], false), reason('config.problem.shortcuts', { field: 'shortcuts' })],
  ['mcp-settings.ts', () => returned(parseMcp(1, [], 'linux')), reason('config.problem.mcp', { field: 'mcp' })],
  ['signals-config.ts', () => returned(parseSignals(1)), reason('config.problem.objectWith', { field: 'signals', keys: 'green, yellow, red, onOpen' })],
  ['reviewer-config.ts', () => returned(parseReviewer({ on: 1 })), reason('config.problem.trueOrFalse', { field: 'reviewer.on' })],
  ['accounts-config.ts', () => returned(parseAccounts(1)), reason('config.problem.accounts', { field: 'accounts', values: ACCOUNT_PROVIDERS.join(', ') })],
  ['editor-config.ts', () => returned(parseEditorConfig(undefined, [])), reason('config.problem.editorRequired', { field: 'editor' })],
  ['template-declaration.ts', () => parseDefinitions({ a: { type: 'number' } }), reason('config.problem.definitionType', { field: 'variableDefinitions.a' })],
];

for (const [what, run, expected] of CASES) {
  test(`a refused value carries its reason: ${what} (#1321)`, () => {
    assert.throws(run, (err: unknown) => {
      assert.ok(err instanceof ReasonError, String(err));
      assert.deepEqual(err.reason, expected);
      return true;
    });
  });
}
