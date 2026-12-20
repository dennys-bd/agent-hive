import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { maskPaths } from '../src/home-log.js';
import { type KnownNames, maskNames, maskTokens, type NamedComb, type NamedState, type ReportName, reportNames } from '../src/report-mask.js';

const COMB: NamedComb = { comb: { workspaces: [{ name: 'acme-app' }], sources: [{ name: 'board' }] } };
const STATE: NamedState = {
  tasks: [{ item: { itemId: 'board:12', id: '12', title: 'Fix login', body: '', url: '', source: 'board' }, boardColumn: 'Ready', auto: true }],
  activities: [{ id: 'A1', kind: 'task', workspace: 'acme-app', slug: '12-fix-login', branch: 'hive/12-fix-login' }],
  activityRecords: [{ id: 'A1', taskIds: ['board:12'], slug: '12-fix-login', sessions: [] }],
};
const KNOWN: KnownNames = {
  repositories: ['acme/widgets'], accounts: ['ana-gh', 'ana.gl'], hosts: ['git.example.com', 'acme.atlassian.net'], user: 'ana', machines: ['ana-mbp.local', 'ana-mbp'],
};
const NAMES = reportNames(COMB, STATE, KNOWN);
const workspace = (value: string): ReportName => ({ kind: 'workspace', key: value, value });

test('every kind of name in a log line becomes its alias: workspace and source, task title, slug and branch, repository and owner, account, service host, user and machine (#736)', () => {
  const line = 'INFO workspace acme-app task board:12 slug=12-fix-login branch=hive/12-fix-login title="Fix login" repo=acme/widgets owner=acme login=ana-gh gitlab=ana.gl gitlab-host=git.example.com site=acme.atlassian.net user=ana host=ana-mbp.local short=ana-mbp';
  assert.deepEqual(maskNames([line], NAMES), [
    'INFO workspace <workspace-1> task <workspace-2>:12 slug=<task-1> branch=<task-1> title="<task-1>" repo=<repo-1> owner=<account-1> login=<account-2> gitlab=<account-3> gitlab-host=<host-1> site=<host-2> user=<user> host=<machine> short=<machine>',
  ]);
});

test('texts masked in one call share one alias table: the error text\'s names keep their aliases in the log (#736, decision 4)', () => {
  const [error, ...log] = maskNames(['Could not start in acme-app', 'INFO board:3 in acme-app'], NAMES);
  assert.equal(error, 'Could not start in <workspace-1>');
  assert.deepEqual(log, ['INFO <workspace-2>:3 in <workspace-1>']);
});

test('the same value keeps its alias across lines, numbered in the order the report first shows it (#736)', () => {
  const lines = ['ERROR board:3 failed', 'INFO acme-app ready', 'INFO board:4 in acme-app'];
  assert.deepEqual(maskNames(lines, NAMES), ['ERROR <workspace-1>:3 failed', 'INFO <workspace-2> ready', 'INFO <workspace-1>:4 in <workspace-2>']);
});

test('a longer name that contains a shorter one is masked whole (#736)', () => {
  assert.deepEqual(maskNames(['web-admin calls web'], [workspace('web'), workspace('web-admin')]), ['<workspace-1> calls <workspace-2>']);
});

test('what names no one stays: stage, state, sha, pty, levels and numbers (#736)', () => {
  const line = 'INFO acme-app stage=dev state=working sha=1a2b3c4 pty=7 took 42ms';
  assert.deepEqual(maskNames([line], NAMES), ['INFO <workspace-1> stage=dev state=working sha=1a2b3c4 pty=7 took 42ms']);
});

test('a value shorter than 3 characters is never masked (#736)', () => {
  const short: ReportName[] = [workspace('ui'), { kind: 'task', key: 'board:1', value: 'Go' }];
  assert.deepEqual(maskNames(['INFO ui Go build'], short), ['INFO ui Go build']);
});

test('after maskPaths, no absolute or home path and no name survives, on POSIX and on Windows (#736)', () => {
  const posix = maskPaths('ERROR spawn failed in /Users/ana/code/acme-app/.hive/worktrees/x (see ~/notes) and /opt/acme-app/bin', 'darwin', '/Users/ana');
  const [maskedPosix] = maskNames([posix], NAMES);
  assert.doesNotMatch(maskedPosix ?? '', /\/Users|~\/|\/opt|acme-app/);
  // the name first: maskPaths takes everything after the home up to a quote, a colon or the line's end as the path
  const win32 = maskPaths('ERROR acme-app: spawn failed in C:\\Users\\ana\\code\\acme-app\\x', 'win32', 'C:\\Users\\ana');
  const [maskedWin32] = maskNames([win32], NAMES);
  assert.doesNotMatch(maskedWin32 ?? '', /C:\\|acme-app/);
  assert.match(maskedWin32 ?? '', /^ERROR <workspace-1>: spawn failed in <path>/);
});

test('maskTokens hides every provider\'s token shape, and leaves ordinary words (#761)', () => {
  const tail = randomBytes(20).toString('hex'); // built at runtime: no token shape is a literal here
  for (const prefix of ['ghp_', 'gho_', 'github_pat_', 'glpat-', 'sk-ant-oat01-', 'sk-proj-', 'ATATT3x', 'pk_81000001_']) {
    assert.equal(maskTokens(`Bearer ${prefix}${tail}, then`), 'Bearer <token>, then', prefix);
  }
  for (const prefix of ['ghp_', 'sk-ant-', 'glsoat-', 'glagent-', 'pk_81000001_']) {
    for (const before of ['[31m', 'x_', '%3D']) assert.equal(maskTokens(`${before}${prefix}${tail}`), `${before}<token>`, before + prefix); // coloured or URL-encoded output
  }
  for (const scheme of ['Bearer', 'Basic', 'bearer']) assert.equal(maskTokens(`${scheme} eyJ${tail}/+==`), `${scheme} <token>`);
  for (const text of ['Basic authentication-is-required', 'hive/12-ask-for-a-longer-name', 'task-for-a-longer-branch', 'sk-short', 'the desk-lamp is on', 'pk_a_primary_key_of_the_table', tail]) assert.equal(maskTokens(text), text);
});
