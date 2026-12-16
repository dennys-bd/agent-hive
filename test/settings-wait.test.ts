import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/ui/i18n.js';
import { splitEntries, withCondition } from '../src/ui/lib/settings-wait.js';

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
