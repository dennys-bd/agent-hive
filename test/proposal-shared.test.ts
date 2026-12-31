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
  for (const sent of [{ kind: 'command', name: 'test', value: { command: 'x' } }, { kind: 'semaphore', name: 'memory', value: { limit: 2 } }]) {
    assert.equal(applyItem(config, 'gone', item(sent)), config);
  }
});
