import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig, parseConfig } from '../src/config.js';
import { migrateConfig, migrateRetiredKeys, migrateTransitions, migrateDefaultAgent, migrateAgentArgs, migrateCodexArgs, migrateCopilot, migrateAgentTiers, migrateAgentDefaults, migrateFileIcons, migrateGlobalVariables, migrateVariableDefinitions, migrateFlows, migrateOnApprove, migrateClaudePlanSidebar, migrateKeepDeletedOut, migrateCopyDocuments, migrateOnClose, migrateStageActions, migrateWorkspaces, migrateCreateIn, migrateWorkspaceValues, transitionsOf, migrateLinuxStallLimit } from '../src/config-migrate.js';
import { combConfig, FILTER, LOCAL_STAGES } from './fakes.js';
import { tempDir } from './temp-dir.js';
import { AGENT_TIERS_DEFAULT } from '../src/types.js';

const DEV = { name: 'dev', command: 'pnpm dev', env: { PORT: '3000' } };
const TEST = { name: 'test', command: 'pnpm test', env: {} };
const LINT = { name: 'lint', command: 'pnpm lint', env: {} };

// #755: no migration past #511's: what migrateWorkspaces writes is refused naming the keys that replaced command and workspaces
const GONE = 'hive.config.json: "comb.commands[0].command" is gone: a command holds "impls" (one { "workspace", "command" } per workspace, null for the other workspaces) and "menu"';

// A hive.config.json from before #511: each workspace carries its own commands and its setup timeout in minutes.
const legacy = (workspaces: unknown[]): Record<string, unknown> => {
  const raw = combConfig({ workspaces, stages: LOCAL_STAGES }); // no source: the stages name none
  return { ...raw, comb: { ...(raw.comb as Record<string, unknown>), commands: undefined } };
};
const combOf = (raw: unknown): Record<string, unknown> => (raw as { comb: Record<string, unknown> }).comb;

test('a pre-#511 file moves each workspace\'s commands into comb.commands and turns setupTimeoutMinutes into setupTimeout (#511)', () => {
  const raw = legacy([
    { name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', setup: 'RUN a', setupTimeoutMinutes: 7, commands: [DEV, TEST] },
    { name: 'web', path: '/web', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', setup: 'RUN b', commands: [{ ...DEV }, LINT] },
  ]);
  const migrated = migrateWorkspaces(raw);
  assert.deepEqual(combOf(migrated).workspaces, [
    { name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', setup: 'RUN a', setupTimeout: '7m' },
    { name: 'web', path: '/web', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', setup: 'RUN b', setupTimeout: '5m' },
  ], 'minutes kept; an absent key with a setup meant the old 5 min');
  assert.deepEqual(combOf(migrated).commands, [
    { ...DEV, workspaces: ['hive', 'web'] }, { ...TEST, workspaces: ['hive'] }, { ...LINT, workspaces: ['web'] },
  ]);
  assert.throws(() => parseConfig(migrated), { message: GONE });
  assert.ok(Array.isArray(combOf(raw).workspaces) && 'commands' in (combOf(raw).workspaces as object[])[0], 'the input is not mutated');
});

test('a same-named but different command in a later workspace is renamed <name> (<workspace>) (#511)', () => {
  const migrated = migrateWorkspaces(legacy([
    { name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', commands: [DEV] },
    { name: 'web', path: '/web', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', commands: [{ ...DEV, command: 'vite' }] },
  ]));
  assert.deepEqual(combOf(migrated).commands, [{ ...DEV, workspaces: ['hive'] }, { ...DEV, name: 'dev (web)', command: 'vite', workspaces: ['web'] }]);
  assert.throws(() => parseConfig(migrated), { message: GONE });
});

test('a workspace with no setup gets no setupTimeout; a non-number setupTimeoutMinutes is carried for the parser to refuse (#511)', () => {
  const migrated = migrateWorkspaces(legacy([{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', commands: [] }]));
  assert.deepEqual(combOf(migrated).workspaces, [{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }]);
  assert.deepEqual(combOf(migrated).commands, []);
  const odd = migrateWorkspaces(legacy([{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', setup: 'RUN a', setupTimeoutMinutes: 'x', commands: [] }]));
  assert.throws(() => parseConfig(odd), { message: 'hive.config.json: "comb.workspaces[0].setupTimeout" must be a timeout like "30s", "10m" or "1h", up to 24h' });
});

test('migrateWorkspaces is idempotent, and a current-shape file comes back as the same reference (#511)', () => {
  const raw = legacy([{ name: 'hive', path: '/repo', env: {}, setup: 'RUN a', commands: [DEV] }]);
  assert.deepEqual(migrateWorkspaces(migrateWorkspaces(raw)), migrateWorkspaces(raw));
  const current = combConfig();
  assert.equal(migrateWorkspaces(current), current);
});

test('non-object input and a file without comb.workspaces come back untouched (#511)', () => {
  for (const raw of [null, 7, 'x', [], {}, { comb: {} }, { comb: { workspaces: 'no' } }]) assert.equal(migrateWorkspaces(raw), raw, JSON.stringify(raw));
});

test('readConfig applies the migration in memory: loadConfig meets comb.commands, now refused (#755), and the file on disk is unchanged (#511)', async (t) => {
  const home = await tempDir(t, 'home-');
  const text = JSON.stringify(legacy([{ name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)', commands: [DEV] }]));
  await writeFile(join(home, 'hive.config.json'), text);
  await assert.rejects(loadConfig(home), { message: GONE }, 'comb.commands[0] exists only once migrated');
  assert.equal(await readFile(join(home, 'hive.config.json'), 'utf8'), text);
});

test('migrateOnClose turns the two #198 switches into onClose: only menu bar off + stop on close is quit; the old keys go (#513)', () => {
  const base = { comb: {} };
  assert.deepEqual(migrateOnClose({ ...base, menuBar: true, stopOnClose: false }), { ...base, onClose: 'menuBar' });
  assert.deepEqual(migrateOnClose({ ...base, menuBar: true, stopOnClose: true }), { ...base, onClose: 'menuBar' });
  assert.deepEqual(migrateOnClose({ ...base, menuBar: false, stopOnClose: true }), { ...base, onClose: 'quit' });
  assert.deepEqual(migrateOnClose({ ...base, menuBar: false, stopOnClose: false }), { ...base, onClose: 'menuBar' }, 'workers kept running: the tray comes back');
  assert.deepEqual(migrateOnClose({ ...base, menuBar: 'yes' }), { ...base, onClose: 'menuBar' }, 'garbage is the non-destructive choice');
  assert.deepEqual(migrateOnClose({ ...base, onClose: 'quit', menuBar: true }), { ...base, onClose: 'quit' }, 'a present onClose wins');
  const today = { ...base, onClose: 'quit' };
  assert.equal(migrateOnClose(today), today, 'nothing to do: same reference');
  const neither = { ...base };
  assert.equal(migrateOnClose(neither), neither, 'no key at all: the parser names onClose');
  assert.equal(migrateOnClose(null), null);
});

test('migrateConfig runs both migrations (#511, #513)', () => {
  const migrated = migrateConfig({ comb: { workspaces: [{ name: 'a', path: '/a', commands: [] }] }, menuBar: false, stopOnClose: true }) as Record<string, unknown>;
  assert.equal(migrated.onClose, 'quit');
  assert.equal('commands' in ((migrated.comb as { workspaces: Record<string, unknown>[] }).workspaces[0]), false);
});

// A pre-#515 stage: one action per source, on start and on finish, over two sources.
const OLD_STAGE = {
  name: 'dev', from: { work: ['Ready'], notes: ['todo'] }, prompt: 'x', model: 'opus',
  onStart: { work: { type: 'move', column: 'In progress' } },
  onFinish: { work: { type: 'close' }, notes: { type: 'move', column: 'review' } },
};
// A file from before #564: combConfig's one flow back as the flat pair, what the migrations before migrateFlows read
const flat = (file: Record<string, unknown>): Record<string, unknown> => {
  const { flows, ...comb } = combOf(file);
  const [main] = flows as { stages: unknown; transitions: unknown }[];
  return { ...file, comb: { ...comb, stages: main.stages, transitions: main.transitions } };
};
const oldFile = (stages: unknown[]): Record<string, unknown> => flat(combConfig({ stages }));

test('migrateStageActions wraps each single onStart / onFinish action in a one-element list, and keeps everything else (#515)', () => {
  const raw = oldFile([OLD_STAGE, { name: 'gate', from: {}, prompt: '' }]);
  const migrated = migrateStageActions(raw) as Record<string, unknown>;
  const [dev, gate] = combOf(migrated).stages as Record<string, unknown>[];
  assert.deepEqual(dev, {
    ...OLD_STAGE,
    onStart: { work: [{ type: 'move', column: 'In progress' }] },
    onFinish: { work: [{ type: 'close' }], notes: [{ type: 'move', column: 'review' }] },
  });
  assert.deepEqual(gate, { name: 'gate', from: {}, prompt: '' });
  assert.deepEqual({ ...migrated, comb: { ...combOf(migrated), stages: [] } }, { ...raw, comb: { ...combOf(raw), stages: [] } }, 'the rest of the file is kept');
  assert.deepEqual((combOf(raw).stages as Record<string, unknown>[])[0], OLD_STAGE, 'the input is not mutated');
});

test('migrateStageActions is idempotent; a list-shape file or one without stages comes back as the same reference (#515)', () => {
  const raw = oldFile([OLD_STAGE]);
  const once = migrateStageActions(raw);
  assert.deepEqual(migrateStageActions(once), once);
  assert.equal(migrateStageActions(once), once);
  const current = combConfig();
  assert.equal(migrateStageActions(current), current);
  for (const odd of [null, 7, 'x', [], {}, { comb: {} }, { comb: { stages: 'no' } }]) assert.equal(migrateStageActions(odd), odd, JSON.stringify(odd));
});

test('malformed stage actions pass through for the parser to name them (#515)', () => {
  const odd = [
    { name: 'a', from: { work: ['Ready'] }, onFinish: { work: 'Done' } },
    { name: 'b', from: { work: ['Ready'] }, onStart: null },
    'not a stage',
  ];
  const raw = oldFile(odd);
  assert.equal(migrateStageActions(raw), raw);
  const mixed = oldFile([OLD_STAGE, ...odd]);
  assert.deepEqual((combOf(migrateStageActions(mixed)).stages as unknown[]).slice(1), odd);
  const pre286 = flat(combConfig({ source: { type: 'github', owner: 'acme', number: 6, filter: FILTER }, stages: [{ name: 'a', from: { board: ['Ready'] }, onFinish: { board: 'Done' } }] }));
  assert.throws(() => parseConfig(migrateConfig(pre286)), /"comb\.flows\[0\]\.transitions\[0\]\.sources\.board" must be a non-empty array of actions/); // #134: onFinish is the transition's sources now
});

test('migrateConfig chains the stage actions after the others (#511, #513, #515)', () => {
  const migrated = migrateConfig({ ...oldFile([OLD_STAGE]), onClose: undefined, menuBar: false, stopOnClose: true }) as Record<string, unknown>;
  assert.equal(migrated.onClose, 'quit');
  assert.deepEqual(((combOf(migrated).flows as { stages: Record<string, unknown>[] }[])[0].stages[0]).onStart, { work: [{ type: 'move', column: 'In progress' }] });
  const board = { type: 'github', owner: 'acme', number: 6, filter: FILTER };
  const file = flat(combConfig({ source: board, stages: [{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x', onStart: { board: { type: 'move', column: 'In progress' } }, onFinish: { board: { type: 'close' } } }] }));
  // the fixture's own derived flow is dropped: the migration derives it after the single actions became lists
  const old = { ...file, comb: { ...(file.comb as Record<string, unknown>), transitions: undefined } };
  const { comb } = parseConfig(migrateConfig(old));
  assert.deepEqual(comb.flows[0].stages[0], { name: 'dev', from: { board: ['Ready'] }, prompt: 'x', onStart: { board: [{ type: 'move', column: 'In progress' }] } });
  assert.deepEqual(comb.flows[0].transitions[0].sources, { board: [{ type: 'close' }] }, '#134: the listed onFinish became the transition\'s sources');
});

test('migrateConfig wraps a pre-#134 file last: one main flow with the derived transitions (#564)', () => {
  const file = oldFile([{ name: 'dev', from: {}, prompt: 'x' }]);
  const raw = { ...file, comb: { ...combOf(file), transitions: undefined } };
  const { comb } = parseConfig(migrateConfig(raw));
  assert.deepEqual(comb.flows.map((f) => f.name), ['main']);
  assert.deepEqual(comb.flows[0].transitions.map((t) => t.to), ['end'], '#134 derived them before the wrap');
});

test('migrateDefaultAgent gives a pre-#516 file defaultAgent: claude and nothing else; stages keep no agent (#516)', () => {
  const { defaultAgent: _gone, ...raw } = oldFile([{ name: 'dev', from: {}, prompt: 'x' }]);
  const migrated = migrateDefaultAgent(raw) as Record<string, unknown>;
  assert.deepEqual(migrated, { ...raw, defaultAgent: 'claude' });
  assert.equal('defaultAgent' in raw, false, 'the input is not mutated');
  assert.equal('agent' in (combOf(migrated).stages as Record<string, unknown>[])[0], false);
});

test('migrateDefaultAgent returns the same reference when defaultAgent is present, and passes a non-object through (#516)', () => {
  const file = oldFile([]);
  assert.equal(migrateDefaultAgent(file), file);
  const bad = { ...file, defaultAgent: 'codex' };
  assert.equal(migrateDefaultAgent(bad), bad, 'a wrong value is the parser\'s to name');
  assert.equal(migrateDefaultAgent(null), null);
  const list: unknown[] = [];
  assert.equal(migrateDefaultAgent(list), list);
});

test('migrateConfig chains the default agent last: a pre-#513, pre-#515, pre-#516 file parses with defaultAgent claude (#516)', () => {
  const full: Record<string, unknown> = { ...oldFile([OLD_STAGE]), onClose: undefined, menuBar: false, stopOnClose: true };
  const { defaultAgent: _gone, ...raw } = full;
  const migrated = migrateConfig(raw) as Record<string, unknown>;
  assert.deepEqual([migrated.onClose, migrated.defaultAgent], ['quit', 'claude']);
  assert.equal(migrateConfig(migrated), migrated, 'idempotent: a migrated file comes back as the same reference');
});

test('migrateFileIcons gives a pre-#754 file the form defaults; a present key, a wrong one included, comes back as the same reference (#754)', () => {
  const { fileIcons: _gone, ...raw } = oldFile([]);
  assert.deepEqual(migrateFileIcons(raw), { ...raw, fileIcons: { set: 'material', scope: 'all', muted: true } });
  assert.equal('fileIcons' in raw, false, 'the input is not mutated');
  const file = oldFile([]);
  assert.equal(migrateFileIcons(file), file);
  const bad = { ...file, fileIcons: { set: 'seti' } };
  assert.equal(migrateFileIcons(bad), bad, "a wrong value is the parser's to name");
  assert.equal(migrateFileIcons(null), null);
  const list: unknown[] = [];
  assert.equal(migrateFileIcons(list), list);
});

test('migrateConfig fills fileIcons last: a pre-#516, pre-#754 file parses with both defaults, and a migrated file comes back as the same reference (#754)', () => {
  const { defaultAgent: _agent, fileIcons: _icons, ...raw } = combConfig({ stages: LOCAL_STAGES });
  const migrated = migrateConfig(raw);
  const parsed = parseConfig(migrated);
  assert.deepEqual([parsed.defaultAgent, parsed.fileIcons], ['claude', { set: 'material', scope: 'all', muted: true }]);
  assert.equal(migrateConfig(migrated), migrated, 'idempotent');
});

test('a comb with no transitions gets them from its stages: approved after an approval stage, passed after commands and out of a wait (#1191), done otherwise, the last to end, each with its onFinish as sources; no feedback transition for a prompt stage with approval (its feedback is implicit, #757); idempotent (#134)', () => {
  const stages = [
    { name: 'Spec', from: {}, prompt: '/spec', approval: true, onFinish: { board: [{ type: 'move', column: 'Ready' }] } },
    { name: 'Build', from: {}, prompt: '/build', visible: 3 },
    { name: 'Checks', from: {}, action: 'commands', commands: ['lint'] },
    { name: 'CI', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'all', rerunOnce: false },
    { name: 'PR', from: {}, action: 'wait', conditions: ['approval'], onFinish: { board: [{ type: 'close' }] } },
  ];
  const migrated = migrateTransitions({ comb: { stages } }) as { comb: { transitions: unknown[] } };
  assert.deepEqual(migrated.comb.transitions, [
    { from: 'Spec', to: 'Build', when: 'approved', sources: { board: [{ type: 'move', column: 'Ready' }] } },
    { from: 'Build', to: 'Checks', when: 'done' },
    { from: 'Checks', to: 'CI', when: 'verdict', verdict: 'passed' },
    { from: 'CI', to: 'PR', when: 'passed' },
    { from: 'PR', to: 'end', when: 'passed', sources: { board: [{ type: 'close' }] } },
  ]);
  assert.deepEqual((migrated as unknown as { comb: { stages: Record<string, unknown>[] } }).comb.stages.map((s) => 'onFinish' in s), [false, false, false, false, false], 'onFinish moved to the transitions (#134)');
  assert.deepEqual((migrated as unknown as { comb: { stages: Record<string, unknown>[] } }).comb.stages.map((s) => 'visible' in s), [false, false, false, false, false], 'visible left the stage (#134)');
  assert.equal(migrateTransitions(migrated), migrated, 'a comb with transitions comes back as it is');
  assert.deepEqual(transitionsOf([{ name: 'Spec', from: {}, prompt: '/s', approval: true }]), [{ from: 'Spec', to: 'end', when: 'approved' }], 'a prompt stage with approval gets no self loop (#757)');
  const malformed = { comb: { stages: [1] } };
  assert.equal(migrateTransitions(malformed), malformed, 'the parser names a malformed stage');
});

test('migrateRetiredKeys also drops maxConcurrent, which lives in the state now (#727)', () => {
  assert.deepEqual(migrateRetiredKeys({ maxConcurrent: 2, theme: 'dark' }), { theme: 'dark' });
  assert.deepEqual(migrateRetiredKeys({ maxConcurrent: 2, shortcuts: { toggleAuto: null } }), { shortcuts: {} });
});

test('migrateRetiredKeys drops a leftover shortcuts.toggleAuto, whose operation is gone, and keeps the other keys; a file without it is the same reference (#727)', () => {
  const raw = { shortcuts: { toggleAuto: 'CmdOrCtrl+Shift+A', viewFlow: null }, theme: 'dark' };
  assert.deepEqual(migrateRetiredKeys(raw), { shortcuts: { viewFlow: null }, theme: 'dark' });
  const clean = { shortcuts: {}, theme: 'dark' };
  assert.equal(migrateRetiredKeys(clean), clean);
});

test('a pre-#846 Comb gains hiveSource true and createIn hive, today\'s behaviour; present keys are kept, wrong ones for the parser (#846)', () => {
  const raw = combConfig({ stages: LOCAL_STAGES });
  const { hiveSource: _h, createIn: _c, ...comb } = combOf(raw);
  const old = { ...raw, comb };
  assert.deepEqual(combOf(migrateCreateIn(old)), { hiveSource: true, createIn: 'hive', ...comb });
  assert.equal(migrateCreateIn(raw), raw, 'both present: the same reference');
  assert.equal(combOf(migrateCreateIn({ ...raw, comb: { ...comb, hiveSource: 'no' } })).hiveSource, 'no');
  for (const odd of [null, 7, 'x', {}, { comb: 'x' }]) assert.equal(migrateCreateIn(odd), odd, JSON.stringify(odd));
  assert.equal(parseConfig(migrateConfig(old)).comb.createIn, 'hive', 'readConfig\'s chain runs it');
});

test('migrateAgentArgs moves claudeArgs into agentArgs.claude, gives a file with neither an empty list, drops claudeArgs either way, and is idempotent (#924)', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const { agentArgs: _gone, ...bare } = file;
  assert.deepEqual(migrateAgentArgs({ ...bare, claudeArgs: ['--permission-mode', 'auto'] }), { ...bare, agentArgs: { claude: ['--permission-mode', 'auto'] } });
  assert.deepEqual(migrateAgentArgs(bare), { ...bare, agentArgs: { claude: [] } });
  assert.deepEqual(migrateAgentArgs({ ...file, claudeArgs: ['--verbose'] }), file, 'a file with both keeps agentArgs; claudeArgs goes');
  assert.equal(migrateAgentArgs(file), file, "today's shape comes back as the same reference");
  const once = migrateAgentArgs({ ...bare, claudeArgs: ['--x'] });
  assert.deepEqual(migrateAgentArgs(once), once, 'idempotent');
  assert.equal(migrateAgentArgs('x'), 'x');
});

test('migrateConfig runs migrateAgentArgs: a pre-#924 file parses with its claudeArgs as agentArgs.claude (#924)', () => {
  const { agentArgs: _gone, ...raw } = combConfig({ stages: LOCAL_STAGES });
  assert.deepEqual(parseConfig(migrateConfig({ ...raw, claudeArgs: ['--permission-mode', 'auto'] })).agentArgs, { claude: ['--permission-mode', 'auto'], codex: [], copilot: [] });
});

test('migrateCodexArgs gives a saved agentArgs without codex an empty list, keeps one that has it, and migrateConfig runs it after migrateAgentArgs (#927)', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  assert.deepEqual(migrateCodexArgs({ ...file, agentArgs: { claude: ['--verbose'] } }), { ...file, agentArgs: { claude: ['--verbose'], codex: [] } });
  assert.equal(migrateCodexArgs(file), file, "today's shape comes back as the same reference");
  const { agentArgs: _gone, ...bare } = file;
  assert.equal(migrateCodexArgs(bare), bare, 'no agentArgs: migrateAgentArgs makes it first');
  assert.equal(migrateCodexArgs('x'), 'x');
  assert.deepEqual(parseConfig(migrateConfig({ ...bare, claudeArgs: ['--x'] })).agentArgs, { claude: ['--x'], codex: [], copilot: [] });
});

test('migrateAgentDefaults gives a file from before #482 every agent at null in agentModels and on in agentEnabled; a present key is kept; migrateConfig runs it (#482)', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const { agentModels: _m, agentEnabled: _e, ...bare } = file;
  assert.deepEqual(migrateAgentDefaults(bare), { ...bare, agentModels: { claude: null, codex: null }, agentEnabled: { claude: true, codex: true } });
  assert.equal(migrateAgentDefaults(file), file, "today's shape comes back as the same reference");
  const kept = { ...bare, agentModels: { claude: 'opus', codex: null } };
  assert.deepEqual((migrateAgentDefaults(kept) as Record<string, unknown>).agentModels, { claude: 'opus', codex: null });
  assert.equal(migrateAgentDefaults('x'), 'x');
  const parsed = parseConfig(migrateConfig(bare));
  assert.deepEqual([parsed.agentModels, parsed.agentEnabled], [{ claude: null, codex: null, copilot: null }, { claude: true, codex: true, copilot: false }]);
});

test('migrateFlows wraps a flat comb as one main flow and drops the flat keys (#564)', () => {
  const stages = [{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }];
  const transitions = [{ from: 'dev', to: 'end', when: 'done' }];
  const migrated = migrateFlows({ logLevel: 'info', comb: { prefix: 'HIVE', stages, transitions } }) as { logLevel: string; comb: Record<string, unknown> };
  assert.deepEqual(migrated, { logLevel: 'info', comb: { prefix: 'HIVE', flows: [{ name: 'main', stages, transitions }] } });
});

test('migrateFlows returns a comb with flows, or no comb, as the same reference (#564)', () => {
  const withFlows = { comb: { flows: [], stages: [] } }; // both keys: the parser refuses it by name
  assert.equal(migrateFlows(withFlows), withFlows);
  for (const odd of [null, 7, 'x', [], {}, { comb: {} }, { comb: 'no' }]) assert.equal(migrateFlows(odd), odd, JSON.stringify(odd));
});

test('migrateCopilot gives each agent record without copilot no args, no model and off; a file with all three comes back as the same reference (#873)', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const old = { ...file, agentArgs: { claude: ['--x'], codex: [] }, agentModels: { claude: 'opus', codex: null }, agentEnabled: { claude: true, codex: true } };
  assert.deepEqual(migrateCopilot(old), {
    ...old,
    agentArgs: { claude: ['--x'], codex: [], copilot: [] }, agentModels: { claude: 'opus', codex: null, copilot: null }, agentEnabled: { claude: true, codex: true, copilot: false },
  });
  assert.equal(migrateCopilot(file), file, "today's shape comes back as the same reference");
  assert.equal(migrateCopilot('x'), 'x');
  const { agentModels: _models, agentEnabled: _enabled, ...preDefaults } = old;
  assert.deepEqual(parseConfig(migrateConfig(preDefaults)).agentEnabled, { claude: true, codex: true, copilot: false }, 'a pre-#482 file: no migration turns copilot on');
});

test('migrateAgentTiers gives a file from before #1129 every agent with both cells null; a present key, a wrong one included, is kept; migrateConfig runs it (#1129)', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const { agentTiers: _tiers, ...bare } = file;
  assert.deepEqual(migrateAgentTiers(bare), { ...bare, agentTiers: AGENT_TIERS_DEFAULT });
  assert.equal(migrateAgentTiers(file), file, "today's shape comes back as the same reference");
  const wrong = { ...bare, agentTiers: 'x' };
  assert.equal(migrateAgentTiers(wrong), wrong, "a wrong key is the parser's to name");
  assert.equal(migrateAgentTiers('x'), 'x');
  assert.deepEqual(parseConfig(migrateConfig(bare)).agentTiers, AGENT_TIERS_DEFAULT);
  const { agentModels: _m, agentEnabled: _e, ...preDefaults } = bare;
  assert.deepEqual(parseConfig(migrateConfig(preDefaults)).agentTiers, AGENT_TIERS_DEFAULT, 'a pre-#482 file: copilot gets its cells too');
});

test('a file from before #1173 gets an empty top-level variables; a file with one keeps it; idempotent', () => {
  assert.deepEqual(migrateGlobalVariables({ theme: 'system' }), { theme: 'system', variables: {} });
  assert.deepEqual(migrateGlobalVariables({ variables: { chatLanguage: 'pt-BR' } }), { variables: { chatLanguage: 'pt-BR' } });
  const once = migrateGlobalVariables({ theme: 'system' });
  assert.deepEqual(migrateGlobalVariables(once), once);
  assert.deepEqual((migrateConfig({ theme: 'system' }) as { variables: unknown }).variables, {}, 'migrateConfig runs it');
});

test('migrateOnApprove gives a decomposition stage that asks for approval createTasks; a present key, other stages and malformed ones are left alone (#1240)', () => {
  const file = (stages: unknown): unknown => ({ comb: { flows: [{ name: 'main', stages }] } });
  const stage = { name: 'Split', from: {}, approval: true };
  const prompt = { ...stage, prompt: 'Do it.\n/hive:decomposition {url}' };
  const skill = { ...stage, action: 'skill', skill: 'decomposition' };
  const once = migrateOnApprove(file([prompt, skill]));
  assert.deepEqual(once, file([{ ...prompt, onApprove: ['createTasks'] }, { ...skill, onApprove: ['createTasks'] }]));
  assert.equal(migrateOnApprove(once), once, 'idempotent');
  const kept = [
    { ...prompt, onApprove: [] }, { ...prompt, onApprove: 'x' }, { ...prompt, approval: undefined }, { ...stage, prompt: '/hive:decomposition-notes' }, { ...stage, prompt: 3 }, 'x',
  ];
  for (const raw of [file(kept), file('x'), { comb: 'x' }, 'x']) assert.equal(migrateOnApprove(raw), raw);
  assert.deepEqual(migrateConfig(file([prompt])), migrateConfig(file([{ ...prompt, onApprove: ['createTasks'] }])), 'migrateConfig runs it');
});

test('a file from before #1261 gets claudePlanSidebar false; one that has it, a wrong value included, comes back as the same reference; migrateConfig runs it', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const { claudePlanSidebar: _sidebar, ...bare } = file;
  assert.deepEqual(migrateClaudePlanSidebar(bare), { ...bare, claudePlanSidebar: false });
  assert.equal(migrateClaudePlanSidebar(file), file);
  const wrong = { ...bare, claudePlanSidebar: 'x' };
  assert.equal(migrateClaudePlanSidebar(wrong), wrong, "a wrong key is the parser's to name");
  assert.equal(migrateClaudePlanSidebar('x'), 'x');
  assert.equal(parseConfig(migrateConfig(bare)).claudePlanSidebar, false);
});

test('a file from before #1392 gets keepDeletedOut true; one that has it, a wrong value included, comes back as the same reference; migrateConfig runs it', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const { keepDeletedOut: _keep, ...bare } = file;
  assert.deepEqual(migrateKeepDeletedOut(bare), { ...bare, keepDeletedOut: true });
  assert.equal(migrateKeepDeletedOut(file), file);
  const wrong = { ...bare, keepDeletedOut: 'x' };
  assert.equal(migrateKeepDeletedOut(wrong), wrong, "a wrong key is the parser's to name");
  assert.equal(migrateKeepDeletedOut('x'), 'x');
  assert.equal(parseConfig(migrateConfig(bare)).keepDeletedOut, true);
});

test('a file from before #976 gets linuxStallLimit 10; one that has it, a wrong value included, comes back as the same reference; migrateConfig runs it', () => {
  const file = combConfig({ stages: LOCAL_STAGES });
  const { linuxStallLimit: _limit, ...bare } = file;
  assert.deepEqual(migrateLinuxStallLimit(bare), { ...bare, linuxStallLimit: 10 });
  assert.equal(migrateLinuxStallLimit(file), file);
  const wrong = { ...bare, linuxStallLimit: 'x' };
  assert.equal(migrateLinuxStallLimit(wrong), wrong, "a wrong key is the parser's to name");
  assert.equal(migrateLinuxStallLimit('x'), 'x');
  assert.equal(parseConfig(migrateConfig(bare)).linuxStallLimit, 10);
});

test('a workspace from before #1262 gets copyDocuments false; one that has it, a wrong value included, is kept; migrateConfig runs it', () => {
  const raw = { comb: { workspaces: [{ name: 'a' }, { name: 'b', copyDocuments: 'x' }] } };
  const once = migrateCopyDocuments(raw);
  assert.deepEqual(once, { comb: { workspaces: [{ name: 'a', copyDocuments: false }, { name: 'b', copyDocuments: 'x' }] } });
  assert.deepEqual(migrateCopyDocuments(once), once);
  assert.deepEqual(migrateCopyDocuments({ comb: {} }), { comb: {} });
  const file = combConfig({ stages: LOCAL_STAGES }) as { comb: { workspaces: Record<string, unknown>[] } };
  const bare = { ...file, comb: { ...file.comb, workspaces: file.comb.workspaces.map(({ copyDocuments: _copy, ...w }) => w) } };
  assert.equal(parseConfig(migrateConfig(bare)).comb.workspaces[0].copyDocuments, false);
});

test('a file from before #1262 gets empty variableDefinitions; one that has them, a wrong value included, is kept; migrateConfig runs it', () => {
  assert.deepEqual(migrateVariableDefinitions({ theme: 'system' }), { theme: 'system', variableDefinitions: {} });
  const wrong = { variableDefinitions: 'x' };
  assert.equal(migrateVariableDefinitions(wrong), wrong);
  assert.deepEqual((migrateConfig({ theme: 'system' }) as { variableDefinitions: unknown }).variableDefinitions, {});
});

test('a workspace from before #621 gets empty variables; one that has them is kept, and a file with nothing to add comes back as it was (#1262)', () => {
  const old = { comb: { prefix: 'HIVE', workspaces: [{ name: 'a' }, { name: 'b', variables: { x: 'y' } }] } };
  assert.deepEqual(migrateWorkspaceValues(old), { comb: { prefix: 'HIVE', workspaces: [{ name: 'a', variables: {} }, { name: 'b', variables: { x: 'y' } }] } });
  const whole = { comb: { workspaces: [{ name: 'b', variables: {} }] } };
  assert.equal(migrateWorkspaceValues(whole), whole);
  for (const odd of [undefined, {}, { comb: 3 }, { comb: { workspaces: 'x' } }]) assert.equal(migrateWorkspaceValues(odd), odd);
});
