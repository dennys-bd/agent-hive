import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentWords, fullIdentity, identityOf, idOrTitle, plainName, type SessionIdentity, shortName, tabName } from '../src/session-name.js';

// #1267: how the Hive names a session, with and without a specialized agent, an id and a /rename title
const ID = '750fe5b0-0000-4000-8000-000000000001';
const PLAIN: SessionIdentity = { agent: 'claude', id: ID };
const DESIGNER: SessionIdentity = { agent: 'claude', specializedAgent: 'hive:designer', id: ID };
const words = (who: SessionIdentity) => [shortName(who), agentWords(who), idOrTitle(who), plainName(who), tabName(who), fullIdentity(who)];

test('a session with no specialized agent reads its agent\'s name everywhere (#1267)', () => {
  assert.deepEqual(words(PLAIN), ['claude', 'claude', '750fe5b0', 'claude 750fe5b0', 'claude · 750fe5b0', 'claude · 750fe5b0']);
});

test('a specialized agent reads by its short name, beside the agent where no mark sits, in full in the tooltip (#1267)', () => {
  assert.deepEqual(words(DESIGNER), ['designer', 'claude designer', '750fe5b0', 'claude designer 750fe5b0', 'designer · 750fe5b0', 'claude · hive:designer · 750fe5b0']);
});

test('a title takes the id\'s place, and ends the tooltip after the id (#1267)', () => {
  assert.deepEqual(words({ ...DESIGNER, name: 'fix login' }), ['designer', 'claude designer', 'fix login', 'claude designer fix login', 'designer · fix login', 'claude · hive:designer · 750fe5b0 · fix login']);
});

test('before the id is known only the names are left, with no separator (#1267)', () => {
  assert.deepEqual(words({ agent: 'codex', specializedAgent: 'hive:tdd' }), ['tdd', 'codex tdd', undefined, 'codex tdd', 'tdd', 'codex · hive:tdd']);
  assert.deepEqual(words({ agent: 'codex' }), ['codex', 'codex', undefined, 'codex', 'codex', 'codex']);
});

test('identityOf reads a kept session, leaving out what it does not have (#1267)', () => {
  assert.deepEqual(identityOf({ id: ID, agent: 'claude' }), PLAIN);
  assert.deepEqual(identityOf({ id: ID, agent: 'claude', launch: { model: 'opus' } }), PLAIN);
  assert.deepEqual(identityOf({ id: ID, agent: 'claude', name: 'fix login', launch: { specializedAgent: 'hive:designer' } }), { ...DESIGNER, name: 'fix login' });
});
