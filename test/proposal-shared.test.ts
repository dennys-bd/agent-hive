import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { affectsOf, applyItem, parseItems, todayOf } from '../src/proposal-items.js';
import { isProblem, problemText } from '../src/reason.js';
import type { Command, Config, ProposedItem } from '../src/types.js';
import { combConfig, workspacesAt } from './fakes.js';

// The items that write a Hive-wide setting (#1406): what each reads and writes for app, and the other workspaces it names
const TEST: Command = {
  name: 'test', menu: true, env: { MODE: 'ci' }, timeout: '10m',
  impls: [{ workspace: 'site', command: 'npm test', semaphore: 'memory' }, { workspace: null, command: 'make test', semaphore: 'memory' }],
};
const LINT: Command = { name: 'lint', menu: false, env: {}, impls: [{ workspace: 'app', command: 'npm run lint', semaphore: 'memory' }] };
const MEMORY = { name: 'memory', limit: 1, reservation: '1m' };

function configWith(rest: Record<string, unknown> = {}): Config {
  const [base] = workspacesAt('/repo/app');
  const workspaces = ['app', 'site', 'api'].map((name) => ({ ...base, name, path: `/repo/${name}` }));
  return parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }], commands: [TEST, LINT], commandSemaphores: [MEMORY], ...rest }));
}
function item(sent: object): ProposedItem {
  const parsed = parseItems([{ reason: { text: 'why', source: 'session' }, ...sent }]);
  return Array.isArray(parsed) ? parsed[0] : assert.fail(parsed.message);
}
// The config with app's item applied: the parser takes it, and the one given is not changed
function applied(config: Config, sent: object): Config {
  const copy = structuredClone(config);
  const next = applyItem(config, 'app', item(sent));
  assert.deepEqual(config, copy);
  if (isProblem(next)) return assert.fail(problemText(next));
  assert.deepEqual(parseConfig(next), next);
  return next;
}
function refused(config: Config, sent: object): string {
  const next = applyItem(config, 'app', item(sent));
  return isProblem(next) ? problemText(next) : assert.fail('not refused');
}
const today = (config: Config, sent: object): unknown => todayOf(config, 'app', item(sent));
const affects = (config: Config, sent: object): unknown => affectsOf(config, 'app', item(sent));

test('command: a new one with a new semaphore puts both in one config and reaches no other workspace (#1406)', () => {
  const config = configWith();
  const io = { name: 'io', limit: 2, reservation: '30s' };
  const sent = { kind: 'command', name: 'e2e', create: {}, value: { command: ' pnpm e2e ', semaphore: io } };
  assert.equal(today(config, sent), undefined);
  const next = applied(config, sent);
  assert.deepEqual(next.comb.commands, [TEST, LINT, { name: 'e2e', impls: [{ workspace: 'app', command: 'pnpm e2e', semaphore: 'io' }], menu: true, env: {} }]);
  assert.deepEqual(next.commandSemaphores, [MEMORY, io]);
  assert.deepEqual(affects(config, sent), []);
  const quiet = applied(config, { kind: 'command', name: 'e2e', create: { menu: false, timeout: '5m' }, value: { command: 'pnpm e2e' } });
  assert.deepEqual(quiet.comb.commands[2], { name: 'e2e', impls: [{ workspace: 'app', command: 'pnpm e2e' }], menu: false, env: {}, timeout: '5m' });
});

test('command: a line added to an existing one leaves the others, the menu, the env and the timeout; no semaphore comes with it (#1406)', () => {
  const config = configWith();
  const sent = { kind: 'command', name: 'test', value: { command: 'pnpm test' } };
  assert.equal(today(config, sent), undefined, 'the other workspaces\' line is not app\'s own');
  assert.deepEqual(applied(config, sent).comb.commands, [{ ...TEST, impls: [...TEST.impls, { workspace: 'app', command: 'pnpm test' }] }, LINT]);
  assert.deepEqual(affects(config, sent), []);
});

test('command: an own line is replaced in place and keeps its semaphore when the item names none (#1406)', () => {
  const config = configWith({ commandSemaphores: [MEMORY, { name: 'io', limit: 2, reservation: '30s' }] });
  const line = (value: object): object => ({ kind: 'command', name: 'lint', value });
  const lintOf = (next: Config): unknown => next.comb.commands[1].impls;
  assert.deepEqual(today(config, line({ command: 'x' })), { command: 'npm run lint' });
  assert.deepEqual(lintOf(applied(config, line({ command: 'pnpm lint' }))), [{ workspace: 'app', command: 'pnpm lint', semaphore: 'memory' }]);
  assert.deepEqual(today(config, line({ command: 'x', semaphore: 'io' })), { command: 'npm run lint', semaphore: 'memory' });
  assert.deepEqual(lintOf(applied(config, line({ command: 'pnpm lint', semaphore: 'io' }))), [{ workspace: 'app', command: 'pnpm lint', semaphore: 'io' }]);
});

test('command: a semaphore that is already there as the item brings it is used; with other values it is refused (#1406)', () => {
  const config = configWith();
  const sent = (semaphore: object): object => ({ kind: 'command', name: 'lint', value: { command: 'pnpm lint', semaphore } });
  assert.deepEqual(today(config, sent(MEMORY)), { command: 'npm run lint', semaphore: MEMORY }, 'whole, as the item brings it');
  assert.deepEqual(today(config, sent({ ...MEMORY, name: 'io' })), { command: 'npm run lint', semaphore: 'memory' });
  assert.deepEqual(applied(config, sent(MEMORY)).commandSemaphores, [MEMORY]);
  assert.equal(refused(config, sent({ ...MEMORY, limit: 2 })), 'a semaphore "memory" already exists with another limit or reservation');
});

test('command and semaphore: a target that is gone, or a name that is taken, is a problem (#1406)', () => {
  const config = configWith();
  assert.equal(refused(config, { kind: 'command', name: 'gone', value: { command: 'x' } }), 'there is no command "gone"');
  assert.equal(refused(config, { kind: 'command', name: 'test', create: {}, value: { command: 'x' } }), 'a command "test" already exists');
  assert.equal(refused(config, { kind: 'semaphore', name: 'gone', value: { limit: 2, reservation: '1m' } }), 'there is no semaphore "gone"');
});

test('semaphore: only the key it names changes, and each other workspace is named with its commands (#1406)', () => {
  const config = configWith();
  const sent = { kind: 'semaphore', name: 'memory', value: { limit: 2 } };
  assert.deepEqual(today(config, sent), { limit: 1 });
  assert.deepEqual(today(config, { ...sent, value: { reservation: '2m' } }), { reservation: '1m' });
  assert.equal(today(config, { ...sent, name: 'gone' }), undefined);
  assert.deepEqual(applied(config, sent).commandSemaphores, [{ name: 'memory', limit: 2, reservation: '1m' }]);
  const reach = { kind: 'commands', names: ['test'] };
  assert.deepEqual(affects(config, sent), [{ workspace: 'site', reach }, { workspace: 'api', reach }], 'api runs it by the other workspaces\' line; lint is app\'s alone');
  assert.deepEqual(affects(configWith({ commands: [LINT] }), sent), []);
});

test('an item of a workspace the config does not have applies nothing (#1406)', () => {
  const config = configWith();
  const gone = [
    { kind: 'command', name: 'test', value: { command: 'x' } }, { kind: 'semaphore', name: 'memory', value: { limit: 2 } },
    { kind: 'formatter', language: 'go', tool: 'gofmt', value: { enabled: false } }, { kind: 'checker', language: 'go', tool: 'staticcheck', value: { enabled: false } },
    { kind: 'languageServer', language: 'go', value: { here: false } },
  ];
  for (const sent of gone) assert.equal(applyItem(config, 'gone', item(sent)), config);
});

const languages = (value: object): Record<string, unknown> => ({ editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: value } });
const scopeNames = (...names: string[]): unknown => names.map((workspace) => ({ workspace, reach: { kind: 'scope' } }));

for (const [kind, key] of [['formatter', 'formatters'], ['checker', 'checkers']] as const) {
  const sent = (value: object): object => ({ kind, language: 'typescript', tool: 'biome', value });
  const entry = (config: Config): unknown => config.editor.languages.typescript?.[key];

  test(`${kind}: with no entry it is on everywhere with no arguments, and each key is written alone (#1406)`, () => {
    const config = configWith();
    assert.deepEqual(today(config, sent({ enabled: false, args: ['-x'], here: false })), { enabled: true, args: [], here: true });
    assert.deepEqual(today(config, sent({ args: ['-x'] })), { args: [] });
    assert.deepEqual(entry(applied(config, sent({ enabled: false }))), { biome: { enabled: false, args: [], workspaces: 'all' } });
    assert.deepEqual(entry(applied(config, sent({ args: ['--a', '--b'] }))), { biome: { enabled: true, args: ['--a', '--b'], workspaces: 'all' } });
    assert.deepEqual(entry(applied(config, sent({ here: false }))), { biome: { enabled: true, args: [], workspaces: ['site', 'api'] } });
  });

  test(`${kind}: an entry keeps what the item does not name, and its language's other settings stay (#1406)`, () => {
    const other = kind === 'formatter' ? 'prettier' : 'eslint';
    const kept = { enabled: false, args: [], workspaces: ['site'] };
    const config = configWith(languages({ typescript: { server: { workspaces: ['api'] }, [key]: { biome: { enabled: true, args: ['-x'], workspaces: ['site'] }, [other]: kept } } }));
    assert.deepEqual(today(config, sent({ enabled: true, args: ['-y'], here: true })), { enabled: true, args: ['-x'], here: false });
    const next = applied(config, sent({ here: true }));
    assert.deepEqual(entry(next), { biome: { enabled: true, args: ['-x'], workspaces: ['app', 'site'] }, [other]: kept });
    assert.deepEqual(next.editor.languages.typescript?.server, { workspaces: ['api'] });
    assert.deepEqual(entry(applied(next, sent({ here: false }))), { biome: { enabled: true, args: ['-x'], workspaces: ['site'] }, [other]: kept });
    assert.deepEqual(entry(applied(config, sent({ here: false, args: ['-z'] }))), { biome: { enabled: true, args: ['-z'], workspaces: ['site'] }, [other]: kept });
  });

  test(`${kind}: the others of its scope are named for the switch and the arguments, never for this workspace's place in it (#1406)`, () => {
    const config = configWith();
    for (const value of [{ args: ['-x'] }, { enabled: false }, { enabled: true, here: false }]) assert.deepEqual(affects(config, sent(value)), scopeNames('site', 'api'), JSON.stringify(value));
    assert.deepEqual(affects(config, sent({ here: false })), []);
    // web too: biome's checker shares its arguments with it, and a language with no entry is on everywhere
    const scoped = { [key]: { biome: { enabled: false, args: [], workspaces: ['app', 'site'] } } };
    const off = configWith(languages({ typescript: scoped, web: scoped }));
    assert.deepEqual(affects(off, sent({ args: ['-x'] })), scopeNames('site'), 'on or off');
  });

  test(`${kind}: an unknown language or tool has no value today and names no one (#1406)`, () => {
    for (const target of [{ language: 'cobol' }, { language: 'constructor' }, { tool: 'nope' }, { tool: 'constructor' }, { language: 'go' }]) {
      assert.equal(today(configWith(), { ...sent({ here: true }), ...target }), undefined, JSON.stringify(target));
      assert.deepEqual(affects(configWith(), { ...sent({ enabled: true }), ...target }), [], JSON.stringify(target));
    }
  });
}

test('a checker with its own server shares its arguments among its languages: their scopes are joined, for the arguments alone (#1406)', () => {
  const biome = (workspaces: string[]): object => ({ enabled: true, args: [], workspaces });
  const both = (key: string): Config => configWith(languages({ typescript: { [key]: { biome: biome(['site']) } }, web: { [key]: { biome: biome(['api']) } } }));
  const sent = (kind: string, value: object): object => ({ kind, language: 'typescript', tool: 'biome', value });
  assert.deepEqual(affects(both('checkers'), sent('checker', { args: ['-x'] })), scopeNames('site', 'api'));
  assert.deepEqual(affects(both('checkers'), sent('checker', { enabled: false })), scopeNames('site'));
  assert.deepEqual(affects(both('formatters'), sent('formatter', { args: ['-x'] })), scopeNames('site'));
});

test('languageServer: this workspace in or out of its scope, and no other workspace named (#1406)', () => {
  const config = configWith();
  const sent = (here: boolean): object => ({ kind: 'languageServer', language: 'python', value: { here } });
  assert.deepEqual(today(config, sent(false)), { here: true });
  const out = applied(config, sent(false));
  assert.deepEqual(out.editor.languages, { python: { server: { workspaces: ['site', 'api'] } } });
  assert.deepEqual(today(out, sent(true)), { here: false });
  assert.deepEqual(applied(out, sent(true)).editor.languages, { python: { server: { workspaces: ['app', 'site', 'api'] } } });
  assert.deepEqual(affects(config, sent(false)), []);
  for (const language of ['cobol', 'constructor', 'markdown']) assert.equal(today(config, { ...sent(true), language }), undefined, language);
});
