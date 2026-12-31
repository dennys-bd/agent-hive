import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE } from '../src/config.js';
import { affectsOf, applyItem, parseItems, PROPOSED_ITEM, STORED_ITEM, todayOf } from '../src/proposal-items.js';
import { isProblem, problemText } from '../src/reason.js';
import { configFrom } from '../src/settings-save.js';
import type { Config, ProposedItem, Workspace } from '../src/types.js';
import { withVariable } from '../src/variable-save.js';
import { combConfig, workspacesAt } from './fakes.js';
import { tempDir } from './temp-dir.js';

// The items of a proposal (#1405): what each own kind reads and writes, and what a sent list may hold
const reason = { text: 'the repository says so', source: { file: 'package.json' } } as const;

function items(...sent: object[]): ProposedItem[] {
  const parsed = parseItems(sent.map((item) => ({ reason, ...item })));
  return Array.isArray(parsed) ? parsed : assert.fail(parsed.message);
}
const item = (sent: object): ProposedItem => items(sent)[0];
function refused(...sent: object[]): [number | undefined, string] {
  const parsed = parseItems(sent.map((one) => ({ reason, ...one })));
  return Array.isArray(parsed) ? assert.fail('not refused') : [parsed.index, parsed.message];
}
function applied(config: Config, sent: ProposedItem): Config {
  const next = applyItem(config, 'app', sent);
  return isProblem(next) ? assert.fail(problemText(next)) : next;
}

// A home whose saved file holds app and site, and the config a Settings save of it with nothing edited gives
async function saved(t: TestContext, app: Partial<Workspace> = {}): Promise<{ home: string; config: Config }> {
  const home = await tempDir(t, 'home-');
  const [base] = workspacesAt('/repo/app');
  const workspaces = [{ ...base, name: 'app', ...app }, { ...base, name: 'site', path: '/repo/site', variables: { lang: 'site-own' } }];
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }], variables: { lang: 'en' }, variableDefinitions: { lang: { type: 'text' } } })));
  return { home, config: await configFrom(home, { prefix: 'HIVE' }) };
}
// What the Settings form's save writes when app's card has `edit`
const formSave = (home: string, config: Config, edit: Partial<Workspace>): Promise<Config> =>
  configFrom(home, { prefix: 'HIVE', workspaces: config.comb.workspaces.map((w) => (w.name === 'app' ? { ...w, ...edit } : w)) });

const TEXT_KINDS = [
  ['setup', 'COPY .env\nRUN pnpm install\n', 'RUN old'], ['teardown', 'RUN docker compose down', 'RUN old'],
  ['setupTimeout', '5m', '1m'], ['teardownTimeout', '2m', '1m'], ['baseBranch', 'develop', 'main'],
] as const;

for (const [kind, value, before] of TEXT_KINDS) {
  test(`${kind}: today's value, none or the workspace's own, and the config the form saves for the same change (#1405)`, async (t) => {
    const { home, config } = await saved(t);
    const copy = structuredClone(config);
    const sent = item({ kind, value });
    assert.equal(todayOf(config, 'app', sent), undefined);
    assert.deepEqual(applyItem(config, 'app', sent), await formSave(home, config, { [kind]: value }));
    assert.deepEqual(config, copy, 'the config given is not changed');
    assert.deepEqual(affectsOf(config, 'app', sent), []);
    const held = await saved(t, { [kind]: before });
    assert.equal(todayOf(held.config, 'app', sent), before);
    assert.deepEqual(applyItem(held.config, 'app', sent), await formSave(held.home, held.config, { [kind]: value }));
  });
}

test('nestedRepo: today is the path once listed; applying adds it once, after the others (#1405)', async (t) => {
  const { home, config } = await saved(t, { nestedRepos: ['docs'] });
  const site = item({ kind: 'nestedRepo', value: 'site' });
  assert.equal(todayOf(config, 'app', site), undefined);
  assert.equal(todayOf(config, 'app', item({ kind: 'nestedRepo', value: 'docs' })), 'docs');
  const next = applied(config, site);
  assert.deepEqual(next, await formSave(home, config, { nestedRepos: ['docs', 'site'] }));
  assert.deepEqual(applyItem(next, 'app', site), next);
  assert.deepEqual(affectsOf(config, 'app', site), []);
});

test('variable: today is the workspace\'s own value, never the global one; applying keeps the global and the other workspaces\' (#1405)', async (t) => {
  const { config } = await saved(t);
  const sent = item({ kind: 'variable', name: 'lang', value: 'pt' });
  assert.equal(todayOf(config, 'app', sent), undefined, 'the global value is not the workspace\'s');
  const next = applied(config, sent);
  assert.deepEqual(next, withVariable(config, 'lang', { global: 'en', workspaces: { app: 'pt', site: 'site-own' } }));
  assert.deepEqual([next.variables, next.comb.workspaces.map((w) => w.variables)], [{ lang: 'en' }, [{ lang: 'pt' }, { lang: 'site-own' }]]);
  const none = applied(config, item({ kind: 'variable', name: 'lang', value: null }));
  assert.equal(todayOf(none, 'app', sent), null, 'null is a value');
  assert.deepEqual(affectsOf(config, 'app', sent), []);
});

test('an item of a workspace the config does not have has no value today and applies nothing (#1405)', async (t) => {
  const { config } = await saved(t);
  for (const sent of items({ kind: 'setup', value: 'RUN x' }, { kind: 'nestedRepo', value: 'docs' }, { kind: 'variable', name: 'lang', value: 'pt' })) {
    assert.equal(todayOf(config, 'gone', sent), undefined);
    assert.equal(applyItem(config, 'gone', sent), config);
  }
});

test('parseItems trims what the form trims and keeps a script as it was sent (#1405)', () => {
  assert.deepEqual(
    items({ kind: 'setup', value: '\nRUN x \n' }, { kind: 'setupTimeout', value: ' 5m ' }, { kind: 'baseBranch', value: ' main ' }, { kind: 'nestedRepo', value: ' docs ' }).map((i) => i.value),
    ['\nRUN x \n', '5m', 'main', 'docs'],
  );
});

test('parseItems refuses a malformed item with its index and the cause (#1405)', () => {
  const ok = { kind: 'teardown', value: 'RUN y' };
  for (const [kind] of TEXT_KINDS) assert.deepEqual(refused(ok, { kind: kind === 'teardown' ? 'setup' : kind, value: ' \n' })[0], 1, kind);
  assert.equal(refused({ kind: 'nestedRepo', value: ' ' })[0], 0);
  const [at, message] = refused(ok, { kind: 'setup', value: 'RUN x', env: { A: 'hidden-value' } });
  assert.equal(at, 1);
  assert.match(message, /env/);
  assert.doesNotMatch(message, /hidden-value/);
  assert.match(refused({ kind: 'colour', value: 'red' })[1], /unknown kind "colour".*setup.*languageServer/);
  assert.equal(refused({ ...ok, reason: { text: ' ', source: 'session' } })[0], 0);
  assert.deepEqual(parseItems([null]), { index: 0, message: 'an item must be an object' });
  assert.match(refused({ value: 'x' })[1], /^kind must be one of setup, /);
  assert.match(refused({ kind: { toString: 1, valueOf: 1 } })[1], /^kind must be one of setup, /, 'a kind that is no text is refused, never thrown');
  assert.ok(refused({ kind: 'k'.repeat(5000) })[1].length < 300);
});

test('parseItems refuses a second item on one target; other names and other paths pass (#1405)', () => {
  const twice = 'another item of the list has the same target';
  assert.deepEqual(refused({ kind: 'setup', value: 'RUN a' }, { kind: 'setup', value: 'RUN b' }), [1, twice]);
  assert.deepEqual(refused({ kind: 'variable', name: 'a', value: 1 }, { kind: 'variable', name: 'a', value: 2 }), [1, twice]);
  assert.deepEqual(refused({ kind: 'nestedRepo', value: 'docs' }, { kind: 'nestedRepo', value: 'docs ' }), [1, twice]);
  assert.equal(items({ kind: 'variable', name: 'a', value: 1 }, { kind: 'variable', name: 'b', value: 1 }, { kind: 'nestedRepo', value: 'docs' }, { kind: 'nestedRepo', value: 'site' }).length, 4);
});

test('parseItems refuses what is no list of 1 to 50 items, with no index (#1405)', () => {
  const message = 'items must be a list of 1 to 50 items';
  const many = Array.from({ length: 51 }, (_, i) => ({ kind: 'variable', name: `v${i}`, value: i, reason }));
  for (const raw of [undefined, {}, [], many]) assert.deepEqual(parseItems(raw), { message });
  assert.equal((parseItems(many.slice(1)) as ProposedItem[]).length, 50);
});

test('every kind a session may send is one the store reads back (#1405)', () => {
  const kinds = (union: typeof PROPOSED_ITEM | typeof STORED_ITEM): string[] => union.options.map((option) => option.shape.kind.value);
  assert.deepEqual(kinds(STORED_ITEM), kinds(PROPOSED_ITEM));
});

test('parseItems refuses an env key at every level of a command and of a semaphore, and what names nothing (#1406)', () => {
  const env = { A: 'hidden-value' };
  const memory = { name: 'memory', limit: 1, reservation: '1m' };
  const command = { kind: 'command', name: 'test', value: { command: 'x' } };
  const semaphore = { kind: 'semaphore', name: 'memory', value: { limit: 1 } };
  const cases = [
    { ...command, env }, { ...command, value: { command: 'x', env } }, { ...command, create: { env } }, { ...command, value: { command: 'x', semaphore: { ...memory, env } } },
    { ...semaphore, env }, { ...semaphore, value: { limit: 1, env } }, { ...semaphore, value: {} }, { ...command, value: { command: ' ' } }, { ...command, name: ' ' },
    { ...command, value: { command: 'x', menu: false } }, { ...command, value: { command: 'x', timeout: '1m' } },
  ];
  for (const sent of cases) {
    const [at, message] = refused({ kind: 'teardown', value: 'RUN y' }, sent);
    assert.equal(at, 1, JSON.stringify(sent));
    assert.doesNotMatch(message, /hidden-value/);
  }
  assert.match(refused(cases[3])[1], /value\.semaphore: Unrecognized key: "env"/);
  assert.match(refused({ ...command, value: { command: 'x', semaphore: { name: 'io' } } })[1], /value\.semaphore: must be a semaphore's name, or its name, limit and reservation alone/);
});

test('parseItems refuses two items on one command or one semaphore; one of each on one name passes (#1406)', () => {
  const twice = 'another item of the list has the same target';
  const command = { kind: 'command', name: 'memory', value: { command: 'x' } };
  const semaphore = { kind: 'semaphore', name: 'memory', value: { limit: 1 } };
  assert.deepEqual(refused(command, { ...command, name: ' memory ', create: {} }), [1, twice]);
  assert.deepEqual(refused(semaphore, { ...semaphore, value: { reservation: '1m' } }), [1, twice]);
  assert.equal(items(command, semaphore).length, 2);
});

test('parseItems refuses an env key and what names nothing in the editor\'s kinds (#1406)', () => {
  const env = { A: 'hidden-value' };
  for (const kind of ['formatter', 'checker']) {
    const tool = { kind, language: 'typescript', tool: 'biome' };
    for (const value of [{}, { here: true, env }, { args: [] }, { args: ['--a b'] }, { args: [' '] }, { enabled: 'yes' }]) assert.equal(refused({ ...tool, value })[0], 0, JSON.stringify(value));
    assert.equal(refused({ ...tool, value: { here: true }, env })[0], 0);
    assert.equal(refused({ ...tool, tool: ' ', value: { here: true } })[0], 0);
  }
  const server = { kind: 'languageServer', language: 'python', value: { here: true } };
  for (const sent of [{ ...server, env }, { ...server, value: { here: true, env } }, { ...server, value: {} }, { ...server, language: ' ' }]) assert.equal(refused(sent)[0], 0, JSON.stringify(sent));
});

test('parseItems refuses two items on one tool of a language or one server; another language or kind passes (#1406)', () => {
  const twice = 'another item of the list has the same target';
  const biome = { kind: 'formatter', language: 'typescript', tool: 'biome', value: { here: true } };
  const server = { kind: 'languageServer', language: 'python', value: { here: true } };
  assert.deepEqual(refused(biome, { ...biome, value: { enabled: true } }), [1, twice]);
  assert.deepEqual(refused(server, { ...server, value: { here: false } }), [1, twice]);
  assert.equal(items(biome, { ...biome, language: 'web' }, { ...biome, tool: 'prettier' }, { ...biome, kind: 'checker' }, server, { ...server, language: 'go' }).length, 6);
});
