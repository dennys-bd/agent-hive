import { expect, test } from 'vitest';
import { NO_BUILT_INS } from '../../src/template';
import { renderFor } from '@/lib/workspace-values';
import { LINT_INPUT } from './plugins-fixtures';

test('renderFor gives a workspace its values and built-ins from the lint input, none for a name the read does not hold (#742)', () => {
  const builtIns = { fork: { remote: 'upstream', pr: 'ask' as const, baseRemote: 'upstream' }, baseBranch: 'develop', nestedRepos: ['docs'], gitlabHosts: ['gitlab.com'] };
  const values = { definitions: LINT_INPUT.definitions, variables: { a: { x: 'y' } }, globals: {}, builtIns: { a: builtIns } };
  expect(renderFor(values, 'a')).toEqual({ name: 'a', variables: { x: 'y' }, globals: {}, definitions: LINT_INPUT.definitions, builtIns });
  expect(renderFor(values, 'b')).toEqual({ name: 'b', variables: {}, globals: {}, definitions: LINT_INPUT.definitions, builtIns: NO_BUILT_INS });
});

test('renderFor carries the global values to every workspace (#1173)', () => {
  const values = { definitions: [], variables: { a: { x: '1' } }, globals: { g: 'y' }, builtIns: {} };
  expect(renderFor(values, 'a').globals).toEqual({ g: 'y' });
  expect(renderFor(values, 'unknown').globals).toEqual({ g: 'y' });
});
