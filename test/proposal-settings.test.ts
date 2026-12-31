import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { parseItems } from '../src/proposal-items.js';
import { workspaceSettings, type WorkspaceSettings } from '../src/proposal-settings.js';
import type { Variable } from '../src/template-variables.js';
import type { Config, ProposalFile, Workspace } from '../src/types.js';
import { combConfig, workspacesAt } from './fakes.js';

// What a session reads of its workspace's settings (#1407): field by field, so nothing of another workspace and no env value leaves
const HIVE: Variable[] = [
  { name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false },
  { name: 'rounds', owner: 'hive', type: 'integer', min: 0, max: 5, default: 2, required: false },
];

function configWith(app: Partial<Workspace> = {}, rest: Record<string, unknown> = {}): Config {
  const [base] = workspacesAt('/repo/app');
  const workspaces = [
    { ...base, name: 'app', ...app },
    { ...base, name: 'site', path: '/repo/site', env: { SITE_KEY: 'SECRET-site-env' }, setup: 'RUN SECRET-site-setup', variables: { lang: 'SECRET-site-variable' } },
  ];
  return parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }], ...rest }));
}
function read(config: Config, file: ProposalFile = {}): WorkspaceSettings {
  const workspace = config.comb.workspaces.find((w) => w.name === 'app') ?? assert.fail('no app');
  return workspaceSettings(config, workspace, HIVE, file);
}

test('a workspace with nothing set answers its lists empty and leaves every other key out (#1407)', () => {
  const { variables, ...rest } = read(configWith());
  assert.deepEqual(rest, { workspace: 'app', nestedRepos: [], notNestedRepos: [], env: [], commands: [], semaphores: [], editor: [] });
  assert.deepEqual(variables.map((v) => [v.name, v.value, v.source]), [['flags', 'none', 'default'], ['rounds', 2, 'default']]);
});

test('env entries leave by name only, and nothing another workspace has of its own leaves at all (#1407)', () => {
  const config = configWith({ env: { TOKEN: 'SECRET-app-env' } }, {
    variableDefinitions: { lang: { type: 'text' } },
    commands: [{ name: 'check', menu: true, env: { CHECK_KEY: 'SECRET-command-env' }, impls: [{ workspace: 'app', command: 'pnpm check' }, { workspace: 'site', command: 'SECRET-site-line' }] }],
    editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: { typescript: { custom: [{ name: 'mine', command: 'SECRET-formatter', extensions: ['.ts'], workspaces: ['site'] }] } } },
  });
  const answer = read(config);
  assert.doesNotMatch(JSON.stringify(answer), /SECRET/);
  assert.deepEqual(answer.env, ['TOKEN']);
  assert.deepEqual(answer.commands, [{ name: 'check', menu: true, env: ['CHECK_KEY'], line: { command: 'pnpm check', shared: false }, hasSharedLine: false, otherWorkspaces: ['site'] }]);
  assert.deepEqual(answer.editor, [{ language: 'typescript', formatters: [], checkers: [], custom: [{ name: 'mine', extensions: ['.ts'], here: false }] }]);
});

test('a command answers the line that runs here: its own, the shared one marked, or none (#1407)', () => {
  const answer = read(configWith({}, {
    commandSemaphores: [{ name: 'heavy', limit: 2, reservation: '30s' }],
    commands: [
      { name: 'own', menu: true, env: {}, timeout: '5m', impls: [{ workspace: null, command: 'hidden shared' }, { workspace: 'app', command: 'mine', semaphore: 'heavy' }] },
      { name: 'shared', menu: false, env: {}, impls: [{ workspace: null, command: 'for all' }] },
      { name: 'elsewhere', menu: true, env: {}, impls: [{ workspace: 'site', command: 'theirs' }] },
    ],
  }));
  assert.deepEqual(answer.commands, [
    { name: 'own', menu: true, timeout: '5m', env: [], line: { command: 'mine', semaphore: 'heavy', shared: false }, hasSharedLine: true, otherWorkspaces: [] },
    { name: 'shared', menu: false, env: [], line: { command: 'for all', shared: true }, hasSharedLine: true, otherWorkspaces: [] },
    { name: 'elsewhere', menu: true, env: [], hasSharedLine: false, otherWorkspaces: ['site'] },
  ]);
  assert.deepEqual(answer.semaphores, [{ name: 'heavy', limit: 2, reservation: '30s' }]);
});

test('the texts are the workspace\'s own; the base branch and each variable say where the value comes from (#1407)', () => {
  const texts = { setup: 'RUN pnpm install', teardown: 'RUN down', setupTimeout: '5m', teardownTimeout: '1m' };
  const own = read(configWith({ ...texts, baseBranch: 'develop', nestedRepos: ['docs'], notNestedRepos: ['vendor'], variables: { rounds: 3 } }, { baseBranch: 'main', variables: { flags: 'always' } }));
  const { setup, teardown, setupTimeout, teardownTimeout } = own;
  assert.deepEqual({ setup, teardown, setupTimeout, teardownTimeout }, texts);
  assert.deepEqual([own.baseBranch, own.nestedRepos, own.notNestedRepos], [{ value: 'develop', source: 'workspace' }, ['docs'], ['vendor']]);
  assert.deepEqual(own.variables, [
    { name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], required: false, value: 'always', source: 'global' },
    { name: 'rounds', owner: 'hive', type: 'integer', min: 0, max: 5, required: false, value: 3, source: 'workspace' },
  ]);
  assert.deepEqual(read(configWith({}, { baseBranch: 'main' })).baseBranch, { value: 'main', source: 'global' });
});

test('an editor tool answers its arguments and whether this workspace is in its scope (#1407)', () => {
  const answer = read(configWith({}, {
    editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: { typescript: {
      server: { workspaces: ['app'] },
      formatters: { biome: { enabled: true, args: ['--fix'], workspaces: ['site'] } }, checkers: { eslint: { enabled: false, args: [], workspaces: 'all' } },
    } } },
  }));
  assert.deepEqual(answer.editor, [{
    language: 'typescript', server: { here: true },
    formatters: [{ tool: 'biome', enabled: true, args: ['--fix'], here: false }], checkers: [{ tool: 'eslint', enabled: false, args: [], here: true }], custom: [],
  }]);
});

test('the pending items leave out the applied ones and can be sent back as they are (#1407)', () => {
  const reason = { text: 'why', source: 'session' } as const;
  const session = { runId: 'r1', activityId: 'local:app', agent: 'claude' } as const;
  const at = '2026-12-31T10:00:00.000Z';
  const file: ProposalFile = { asked: { at, session }, proposal: { id: 'p1', at, session, items: [
    { kind: 'setup', value: 'RUN new', reason, id: 'i1', was: 'RUN old', applied: true }, { kind: 'variable', name: 'flags', value: 'always', reason, id: 'i2', applied: false },
  ] } };
  const { pending } = read(configWith(), file);
  assert.deepEqual(pending, { at, items: [{ kind: 'variable', name: 'flags', value: 'always', reason }] });
  assert.deepEqual(parseItems(pending?.items), pending?.items);
});
