import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { createRemote, isTaken, loginFailure, listOwners, pushFirst, pushOptions, type RemoteCall } from '../src/new-workspace-remote.js';
import type { NewRemote, RemoteAccount } from '../src/new-workspace-types.js';
import { NO_SH_SCRIPT } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const run = promisify(execFile);
const TOKEN = `test-${randomUUID()}`;
const GITHUB: RemoteAccount = { host: 'github.com', login: 'ana', from: 'hive' };
const GITLAB: RemoteAccount = { host: 'git.example.com', login: 'ana', from: 'hive' };
const remoteOf = (account: RemoteAccount, owner = 'ana', isPrivate = true): NewRemote => ({ account, owner, repository: 'api', isPrivate });
const http = (status: number, words = 'no'): Error => Object.assign(new Error('Command failed'), { code: 1, stderr: `gh: ${words} (HTTP ${status})` });
const lost = (): Error => Object.assign(new Error('Command failed'), { code: null, killed: true, stderr: '' });

type Reply = unknown;
interface Fake { call: RemoteCall; argv: string[]; envs: (NodeJS.ProcessEnv | undefined)[] }
// Each call answers the first reply whose key its argv starts with; a list is answered in order, its last one kept
function fake(replies: Record<string, Reply | Reply[]>): Fake {
  const argv: string[] = [];
  const envs: (NodeJS.ProcessEnv | undefined)[] = [];
  const left = new Map(Object.entries(replies).map(([key, value]) => [key, Array.isArray(value) ? [...value] : [value]]));
  const exec: RemoteCall['exec'] = async (file, args, opts) => {
    const line = [file, ...args].join(' ');
    argv.push(line);
    envs.push(opts?.env);
    const key = [...left.keys()].filter((each) => line.startsWith(each)).sort((a, b) => b.length - a.length)[0];
    if (key === undefined) throw new Error(`unexpected call: ${line}`);
    const queue = left.get(key) as Reply[];
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    if (answer instanceof Error) throw answer;
    return { stdout: typeof answer === 'string' ? answer : JSON.stringify(answer) };
  };
  return { call: { exec, secret: TOKEN, gitlabHosts: ['git.example.com'] }, argv, envs };
}
const list = (...items: unknown[]): string => JSON.stringify(items); // a list as an answer, not as a queue of answers

test('the owners: the account itself, then its organizations or groups (#1400)', async () => {
  const gh = fake({ 'gh api user/orgs': list({ login: 'acme' }) });
  assert.deepEqual(await listOwners(gh.call, GITHUB), [{ path: 'ana', kind: 'personal' }, { path: 'acme', kind: 'organization' }]);
  assert.deepEqual(gh.argv, ['gh api user/orgs?per_page=100']);
  const glab = fake({ 'glab api groups': list({ full_path: 'acme' }, { full_path: 'acme/web' }) });
  assert.deepEqual(await listOwners(glab.call, GITLAB), [{ path: 'ana', kind: 'personal' }, { path: 'acme', kind: 'group' }, { path: 'acme/web', kind: 'subgroup' }]);
  assert.deepEqual(glab.argv, ['glab api groups?min_access_level=30&per_page=100 --hostname git.example.com']);
});

test('a repository is taken when it answers and free on a 404; any other failure is thrown (#1400)', async () => {
  assert.equal(await isTaken(fake({ 'gh api repos/ana/api': { private: true } }).call, remoteOf(GITHUB)), true);
  assert.equal(await isTaken(fake({ 'gh api repos/ana/api': http(404) }).call, remoteOf(GITHUB)), false);
  await assert.rejects(isTaken(fake({ 'gh api repos/ana/api': http(500) }).call, remoteOf(GITHUB)));
});

test('GitHub: created for the account itself and for an organization (#1400)', async () => {
  const own = fake({ 'gh api repos/ana/api': http(404), 'gh api user/repos': {} });
  assert.deepEqual(await createRemote(own.call, remoteOf(GITHUB), false), { url: 'https://github.com/ana/api' });
  assert.equal(own.argv[1], 'gh api user/repos --method POST -f name=api -F private=true');
  const org = fake({ 'gh api repos/acme/api': http(404), 'gh api orgs/acme/repos': {} });
  await createRemote(org.call, remoteOf(GITHUB, 'acme', false), false);
  assert.equal(org.argv[1], 'gh api orgs/acme/repos --method POST -f name=api -F private=false');
});

test('GitLab: created for the account itself, and for a subgroup by its id (#1400)', async () => {
  const at = '--hostname git.example.com';
  const own = fake({ 'glab api projects/ana%2Fapi': http(404), [`glab api projects ${at}`]: {} });
  assert.deepEqual(await createRemote(own.call, remoteOf(GITLAB), false), { url: 'https://git.example.com/ana/api' });
  assert.equal(own.argv[1], `glab api projects ${at} --method POST -f name=api -f path=api -f visibility=private`);
  const group = fake({ 'glab api projects/acme%2Fweb%2Fapi': http(404), 'glab api groups/acme%2Fweb': { id: 7 }, [`glab api projects ${at}`]: {} });
  await createRemote(group.call, remoteOf(GITLAB, 'acme/web', false), false);
  assert.equal(group.argv[2], `glab api projects ${at} --method POST -f name=api -f path=api -f visibility=public -F namespace_id=7`);
});

test('each failure of the creation has its code (#1400)', async () => {
  const codeOf = async (found: Reply | Reply[], created: Reply, extra: Record<string, Reply> = {}, canAdopt = false): Promise<unknown> =>
    createRemote(fake({ 'gh api repos/ana/api': found, 'gh api user/repos': created, ...extra }).call, remoteOf(GITHUB), canAdopt);
  const empty = { 'gh api repos/ana/api/branches': list() };
  const full = { 'gh api repos/ana/api/branches': list({ name: 'main' }) };
  const done = { url: 'https://github.com/ana/api' };
  assert.deepEqual(await codeOf({ private: true }, {}), { failure: { code: 'taken' } });
  for (const status of [401, 403, 404]) assert.deepEqual(await codeOf(http(404), http(status)), { failure: { code: 'permission' } });
  assert.deepEqual(await codeOf([http(404), { private: true }], http(422)), { failure: { code: 'taken' } });
  assert.deepEqual(await codeOf(http(404), http(422, `bad ${TOKEN} name`)), { failure: { code: 'refused', words: 'gh: bad *** name (HTTP 422)' } });
  assert.deepEqual(await codeOf(http(404), lost()), { failure: { code: 'silent' } });
  assert.deepEqual(await codeOf([http(404), { private: true }], lost(), empty), done, 'created by the request that lost its answer');
  assert.deepEqual(await codeOf([http(404), { private: true }], lost(), full), { failure: { code: 'silent' } });
  assert.deepEqual(await codeOf([http(404), { private: true }], http(502), empty), done, 'a gateway that failed after the host created it');
  assert.deepEqual(await codeOf(http(404), http(503)), { failure: { code: 'silent' } });
  assert.deepEqual(await codeOf({ private: true }, {}, empty, true), done);
  assert.deepEqual(await codeOf({ private: true }, {}, full, true), { failure: { code: 'taken' } });
  assert.deepEqual(await codeOf({ private: false }, {}, empty, true), { failure: { code: 'taken' } }, 'a public one is never adopted as the private one asked for');
  assert.deepEqual(await codeOf(lost(), {}), { failure: { code: 'silent' } });
});

test('GitLab adopts by empty_repo (#1400)', async () => {
  const at = (project: Reply): Promise<unknown> => createRemote(fake({ 'glab api projects/ana%2Fapi': project }).call, remoteOf(GITLAB), true);
  assert.deepEqual(await at({ empty_repo: true, visibility: 'private' }), { url: 'https://git.example.com/ana/api' });
  assert.deepEqual(await at({ empty_repo: false, visibility: 'private' }), { failure: { code: 'taken' } });
  assert.deepEqual(await at({ empty_repo: true, visibility: 'public' }), { failure: { code: 'taken' } });
});

const pushOf = (replies: Record<string, Reply | Reply[]>): Fake => fake({ 'git -C /w config --get remote.origin.url': new Error('no origin'), 'git -C /w': '', ...replies });

test('origin follows the login\'s protocol, and the push goes over HTTPS with the account\'s helper (#1400)', async () => {
  const https = pushOf({ 'gh config get': 'https\n' });
  assert.deepEqual(await pushFirst(https.call, remoteOf(GITHUB), '/w'), { url: 'https://github.com/ana/api' });
  assert.ok(https.argv.includes('git -C /w remote add origin https://github.com/ana/api.git'));
  assert.equal(https.argv.at(-1), `git -C /w ${pushOptions(remoteOf(GITHUB)).join(' ')} push -u origin main`);
  assert.deepEqual([https.envs.at(-1)?.GIT_TERMINAL_PROMPT, https.envs.at(-1)?.GCM_INTERACTIVE, https.envs.at(-1)?.GIT_ASKPASS], ['0', 'never', '']);
  const ssh = pushOf({ 'glab config get git_protocol --host git.example.com': 'ssh', 'glab api projects/ana%2Fapi': { ssh_url_to_repo: 'git@git.example.com:ana/api.git' }, 'git -C /w config --get remote.origin.url': 'https://git.example.com/ana/api.git\n' });
  await pushFirst(ssh.call, remoteOf(GITLAB), '/w');
  assert.ok(ssh.argv.includes('git -C /w remote set-url origin git@git.example.com:ana/api.git'));
  assert.ok(ssh.argv.at(-1)?.includes('credential.helper=!glab auth git-credential'));
  const other = pushOf({ 'gh config get': 'ssh', 'gh api repos/ana/api': { ssh_url: 'git@github.com:eve/api.git' } });
  await pushFirst(other.call, remoteOf(GITHUB), '/w');
  assert.ok(other.argv.includes('git -C /w remote add origin https://github.com/ana/api.git'), 'an address of another repository is not used');
});

test('a push the host did not answer is silent, any other is refused with git\'s words, the token cut out (#1400)', async () => {
  const at = async (err: Error): Promise<unknown> => pushFirst(pushOf({ 'gh config get': 'https', 'git -C /w -c': err }).call, remoteOf(GITHUB), '/w');
  const git = (stderr: string): Error => Object.assign(new Error('Command failed'), { code: 128, stderr });
  assert.deepEqual(await at(lost()), { failure: { code: 'silent' } });
  assert.deepEqual(await at(git('fatal: unable to access: Could not resolve host: github.com')), { failure: { code: 'silent' } });
  assert.deepEqual(await at(git(`remote: denied https://x:${TOKEN}@github.com ${TOKEN}`)), { failure: { code: 'refused', words: 'remote: denied https://***@github.com ***' } });
  const { failure } = await at(git('x'.repeat(900))) as { failure: { words: string } };
  assert.equal(failure.words.length, 500);
});

test('no call carries the token in its argv (#1400)', async () => {
  const created = fake({ 'gh api repos/ana/api': http(404), 'gh api user/repos': {} });
  await createRemote(created.call, remoteOf(GITHUB), false);
  const pushed = pushOf({ 'gh config get': 'https' });
  await pushFirst(pushed.call, remoteOf(GITHUB), '/w');
  assert.ok([...created.argv, ...pushed.argv].every((line) => !line.includes(TOKEN)));
});

test('against a real git, a user\'s insteadOf rule and host helper do not win, and .git/config keeps no token (#1400)', { skip: NO_SH_SCRIPT }, async (t) => {
  const dir = await tempDir(t, 'push-options-');
  const [repo, global, gh] = [join(dir, 'repo'), join(dir, 'gitconfig'), join(dir, 'gh')];
  await writeFile(global, '[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n[credential "https://github.com"]\n\thelper = "!echo password=wrong; :"\n');
  await writeFile(gh, '#!/bin/sh\necho username=x\necho "password=$GH_TOKEN"\n');
  await chmod(gh, 0o755);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GH_TOKEN: TOKEN, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` };
  await run('git', ['init', '-b', 'main', repo], { env });
  await run('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/ana/api.git'], { env });
  const options = pushOptions(remoteOf(GITHUB));
  const pushUrl = await run('git', ['-C', repo, ...options, 'remote', 'get-url', '--push', 'origin'], { env });
  assert.equal(pushUrl.stdout.trim(), 'https://github.com/ana/api.git');
  const filling = run('git', ['-C', repo, ...options, 'credential', 'fill'], { env });
  filling.child.stdin?.end('protocol=https\nhost=github.com\n\n');
  assert.match((await filling).stdout, new RegExp(`password=${TOKEN}`));
  assert.ok(!(await readFile(join(repo, '.git', 'config'), 'utf8')).includes(TOKEN));
});

test('an origin of another repository is refused, and neither changed nor pushed (#1400)', async () => {
  for (const url of ['git@github.com:corp/private.git', 'https://elsewhere.example.com/ana/api.git']) {
    const { call, argv } = pushOf({ 'gh config get': 'https', 'git -C /w config --get remote.origin.url': url });
    assert.deepEqual(await pushFirst(call, remoteOf(GITHUB), '/w'), { failure: { code: 'refused', words: 'origin already points at another repository' } });
    assert.ok(argv.every((line) => !/ (?:set-url|push) /.test(line)));
  }
});

test('the machine\'s own login is read again before it is used; a stored one is its token\'s (#1400)', async () => {
  const machine = (account: RemoteAccount): RemoteAccount => ({ ...account, from: 'machine' });
  assert.equal(await loginFailure(fake({ 'gh api user': { login: 'Ana' } }).call, machine(GITHUB)), undefined);
  assert.deepEqual(await loginFailure(fake({ 'gh api user': { login: 'bob' } }).call, machine(GITHUB)), { code: 'account_gone' });
  assert.deepEqual(await loginFailure(fake({ 'glab api user': { username: 'bob' } }).call, machine(GITLAB)), { code: 'account_gone' });
  assert.deepEqual(await loginFailure(fake({ 'gh api user': lost() }).call, machine(GITHUB)), { code: 'silent' });
  assert.equal(await loginFailure(fake({}).call, GITHUB), undefined);
});
