import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/ui/i18n.js';
import { emptyStage, type StageDraft } from '../src/ui/lib/settings-stages.js';
import { emptyTransition, type TransitionDraft } from '../src/ui/lib/settings-transitions.js';
import { splitEntries, waitsProblem, withCondition } from '../src/ui/lib/settings-wait.js';
import type { Trigger } from '../src/types.js';

// The wait stage's own rules in the form (#1187)
beforeEach(() => setLanguage('en'));

test('withCondition keeps the parser\'s order whatever order the switches move in (#1187)', () => {
  assert.deepEqual(withCondition(['merge'], 'approval', true), ['approval', 'merge']);
  assert.deepEqual(withCondition(['approval', 'ci', 'reviews'], 'ci', false), ['approval', 'reviews']);
  assert.deepEqual(withCondition(['ci'], 'ci', true), ['ci'], 'one already on is there once');
  assert.deepEqual(withCondition(['ci'], 'ci', false), []);
});

test('splitEntries adds a pasted list, keeps what it refused typed and says the first reason (#1187)', () => {
  assert.deepEqual(splitEntries(' acme/site , ,group/subgroup/app', ['acme/api'], 'repository'), { list: ['acme/api', 'acme/site', 'group/subgroup/app'], refused: '' });
  assert.deepEqual(splitEntries('site, acme/web, ACME/Site', ['acme/site'], 'repository'), {
    list: ['acme/site', 'acme/web'], refused: 'site, ACME/Site', message: 'site is not a repository: use owner/name or group/subgroup/name',
  });
  assert.deepEqual(splitEntries('a/b,A/B', [], 'repository'), { list: ['a/b'], refused: 'A/B', message: 'A/B is already in the list' }, 'a repeat inside the same paste');
  assert.deepEqual(splitEntries('  ', ['a/b'], 'repository'), { list: ['a/b'], refused: '' });
});

test('a check repeats only when it is equal, and needs no path (#1187)', () => {
  assert.deepEqual(splitEntries('build, Build, test / *', ['build'], 'check'), { list: ['build', 'Build', 'test / *'], refused: 'build', message: 'build is already in the list' });
});

test('a comma inside parentheses is part of a check\'s name, as a matrix job has it (#1187)', () => {
  assert.deepEqual(splitEntries('test (ubuntu-latest, 20), build', [], 'check'), { list: ['test (ubuntu-latest, 20)', 'build'], refused: '' });
  assert.deepEqual(splitEntries('test (a, b)', ['test (a, b)'], 'check'), { list: ['test (a, b)'], refused: 'test (a, b)', message: 'test (a, b) is already in the list' });
  assert.deepEqual(splitEntries('test (a, build', [], 'check'), { list: ['test (a', 'build'], refused: '' }, 'one never closed splits');
});

const wait = (extra: Partial<StageDraft> = {}): StageDraft => ({ ...emptyStage('f'), name: ' PR ', action: 'wait', ...extra });
const exit = (from: StageDraft, when: Trigger): TransitionDraft => emptyTransition(from, [from], when);
const messageOf = (stage: StageDraft, ...transitions: TransitionDraft[]): string | undefined => waitsProblem({ stages: [stage], transitions })?.message;

test('waitsProblem names the stage and lands on its conditions, the four refusals in their order (#1187)', () => {
  const none = wait({ conditions: [] });
  assert.deepEqual(waitsProblem({ stages: [none], transitions: [exit(none, 'feedback')] }), {
    section: 'flow', message: 'stage PR: check at least one condition', stage: none.id, setting: 'settings.stages.conditions',
  });
  const off = wait({ conditions: ['ci'], ciChecks: 'list', checks: [] });
  assert.equal(messageOf(off, exit(off, 'merged'), exit(off, 'changesRequested')), 'stage PR: changes requested has a transition, but the reviews condition is unchecked');
  assert.equal(messageOf(off), 'stage PR: pick at least one check under only these');
  assert.equal(messageOf(wait({ refusedRepository: 'site' })), 'stage PR: site is not a repository: use owner/name or group/subgroup/name');
  setLanguage('pt');
  assert.equal(messageOf(off, exit(off, 'feedback')), 'etapa PR: feedback tem transição, mas a condição aprovação está desmarcada');
  assert.equal(messageOf(none), 'etapa PR: marque pelo menos uma condição');
});

test('a refused entry counts only while its field shows, and only while it is still refused; another action\'s leftovers never do (#1187)', () => {
  const check = { ciChecks: 'list' as const, checks: ['build'], refusedCheck: 'build' };
  assert.equal(messageOf(wait(check)), 'stage PR: build is already in the list');
  assert.equal(messageOf(wait({ ...check, ciChecks: 'all' })), undefined);
  assert.equal(messageOf(wait({ ...check, conditions: ['approval'] })), undefined);
  assert.equal(messageOf(wait({ ...check, checks: ['e2e'] })), undefined, 'the entry it repeated is gone');
  assert.equal(messageOf(wait({ refusedRepository: 'site', conditions: ['ci'] })), undefined);
  assert.equal(messageOf({ ...wait({ conditions: [] }), action: '' }), undefined);
  const [first, second] = [wait({ name: 'A' }), wait({ name: 'B', conditions: [] })];
  assert.equal(waitsProblem({ stages: [first, second], transitions: [] })?.stage, second.id, 'a stage that is not open is checked too');
});
