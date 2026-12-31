import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Machine } from '../src/machine.js';
import { registerNewWorkspaceRoutes } from '../src/server-new-workspace.js';
import type { Refusal } from '../src/server-tasks.js';
import type { Config, Exec } from '../src/types.js';
import { fakeLog, workspacesAt } from './fakes.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

const TOKEN = `test-${randomUUID()}`;
const ACCOUNT = { host: 'github.com', login: 'ana', from: 'hive' };
const REMOTE = { account: ACCOUNT, owner: 'ana', repository: 'api', isPrivate: true };
const STOPPED: Refusal = { status: 409, message: 'the distro is stopped', code: 'machine_unavailable', reason: 'stopped' };

interface Harness { get(path: string, query?: Record<string, string>): Promise<[number, Record<string, unknown>]>; post(path: string, body: unknown): Promise<[number, Record<string, unknown>]>; lines: string[]; texts: string[]; argv: string[] }

async function routes(t: TestContext, { answer = () => '', machine, refusal, isConfigured = true }: { answer?(line: string): string; machine?: Machine; refusal?: Refusal; isConfigured?: boolean } = {}): Promise<Harness> {
  const [path, config] = await Promise.all([tempDir(t, 'new-remote-'), tempDir(t, 'new-remote-config-')]);
  const argv: string[] = [];
  const exec: Exec = async (file, args) => {
    const line = [file, ...args].join(' ');
    argv.push(line);
    return { stdout: answer(line) };
  };
  const on = machine ?? fakeMachine({ exec });
  const { log, lines } = fakeLog();
  const live = { runtime: { config: { gitlabHosts: ['git.example.com'], comb: { workspaces: [{ ...workspacesAt(path)[0], name: 'api', machine: on.id }] } } as unknown as Config } };
  const app = express();
  app.use(express.json());
  registerNewWorkspaceRoutes(app, {
    requireLive: (res) => { if (!isConfigured) res.status(409).json({ error: 'not configured' }); return isConfigured ? live : undefined; },
    queueSave: (save) => save(), saveSettings: async () => assert.fail('no save here'), log,
    folder: { machineFor: () => on, facts: async () => ({ distros: [] }), workspaces: () => live.runtime.config.comb.workspaces, refusalOf: async () => refusal },
    remote: {
      env: {}, credentialsEnv: { XDG_CONFIG_HOME: config }, gitlabHosts: () => live.runtime.config.gitlabHosts,
      tokenOf: async (login) => { if (login !== 'ana') throw new Error('gone'); return TOKEN; }, ghOf: () => ({ login: async () => 'bia', token: async () => '', invalidate: () => undefined }),
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/new-workspace`;
  const texts: string[] = [];
  const read = async (res: Response): Promise<[number, Record<string, unknown>]> => {
    const text = await res.text();
    texts.push(text);
    return [res.status, JSON.parse(text) as Record<string, unknown>];
  };
  return {
    lines, texts, argv,
    get: async (route, query = {}) => read(await fetch(`${base}/${route}?${new URLSearchParams(query)}`)),
    post: async (route, body) => read(await fetch(`${base}/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })),
  };
}
const notFound = (line: string): string => { throw Object.assign(new Error('Command failed'), { code: 1, stderr: `gh: Not Found (HTTP 404) ${line.length}` }); };

test('the reads: accounts, owners and whether the repository is taken (#1400)', async (t) => {
  const h = await routes(t, { answer: (line) => (line.includes('user/orgs') ? '[{"login":"acme"}]' : line.includes('repos/ana/api') ? '{"id":1}' : line.startsWith('glab') ? '{"username":"bia"}' : '') });
  assert.deepEqual((await h.get('accounts', { machine: 'local' }))[1], {
    accounts: [{ host: 'github.com', login: 'bia', from: 'machine' }, { host: 'gitlab.com', login: 'bia', from: 'machine' }, { host: 'git.example.com', login: 'bia', from: 'machine' }], missing: [], unread: [],
  });
  assert.deepEqual(await h.get('owners', ACCOUNT), [200, { owners: [{ path: 'ana', kind: 'personal' }, { path: 'acme', kind: 'organization' }] }]);
  assert.deepEqual(await h.get('repository', { ...ACCOUNT, owner: 'ana', name: 'api' }), [200, { isTaken: true }]);
});

test('a stopped distro is never called: the stored accounts, then the machine\'s 409 (#1400)', async (t) => {
  const machine = { ...fakeWsl('Ubuntu', { exec: async () => assert.fail('a stopped distro was called') }), whenReady: () => assert.fail('a read waited for it') };
  const h = await routes(t, { machine, refusal: STOPPED });
  assert.deepEqual(await h.get('accounts', { machine: 'wsl:Ubuntu' }), [200, { accounts: [], missing: [], unread: ['gh', 'glab'] }]);
  for (const [status, body] of [await h.get('owners', { ...ACCOUNT, machine: 'wsl:Ubuntu' }), await h.get('repository', { ...ACCOUNT, owner: 'ana', name: 'api', machine: 'wsl:Ubuntu' }), await h.post('remote', { workspace: 'api', remote: REMOTE })]) {
    assert.deepEqual([status, body.reason], [409, 'stopped']);
  }
});

test('step 3 and step 4 take the folder from the config and answer the address (#1400)', async (t) => {
  const h = await routes(t, { answer: (line) => (line.startsWith('gh api repos/') ? notFound(line) : line.startsWith('gh api') ? '{}' : '') });
  assert.deepEqual(await h.post('remote', { workspace: 'api', remote: REMOTE }), [200, { url: 'https://github.com/ana/api' }]);
  assert.deepEqual(await h.post('push', { workspace: 'api', remote: REMOTE, path: '/elsewhere' }), [200, { url: 'https://github.com/ana/api' }]);
  assert.ok(h.argv.every((line) => !line.includes('/elsewhere')));
  assert.equal((await h.post('remote', { workspace: 'web', remote: REMOTE }))[0], 404);
});

test('a failure is a 409 with its code, and the token is in no answer, no log line and no argv (#1400)', async (t) => {
  const h = await routes(t, { answer: (line) => { throw Object.assign(new Error('Command failed'), { code: 1, stderr: `${line.length} ${TOKEN} (HTTP 422)` }); } });
  const [status, body] = await h.post('remote', { workspace: 'api', remote: REMOTE });
  assert.deepEqual([status, body.code, (body.failure as { code: string }).code], [409, 'remote_refused', 'refused']);
  assert.deepEqual((await h.post('push', { workspace: 'api', remote: { ...REMOTE, account: { ...ACCOUNT, login: 'eve' } } }))[1].failure, { code: 'account_gone' });
  assert.equal((await h.get('owners', ACCOUNT))[0], 500);
  assert.ok([...h.texts, ...h.lines, ...h.argv].every((text) => !text.includes(TOKEN)));
  assert.ok(h.lines.some((line) => /remote: refused on local, github\.com \(refused\)/.test(line)));
});

test('a malformed request is a 400, before any call (#1400)', async (t) => {
  const h = await routes(t);
  const remote = (over: object): Promise<[number, unknown]> => h.post('remote', { workspace: 'api', remote: { ...REMOTE, ...over } });
  for (const over of [{ owner: 'a/b' }, { owner: '..' }, { repository: 'a/b' }, { repository: 'api.git' }, { repository: '..' }, { repository: '' }, { isPrivate: 'yes' }, { account: { ...ACCOUNT, host: 'evil.example.com' } }, { account: { ...ACCOUNT, login: '-x y' } }]) {
    assert.equal((await remote(over))[0], 400, JSON.stringify(over));
  }
  assert.equal((await h.get('owners', { ...ACCOUNT, from: 'elsewhere' }))[0], 400);
  assert.equal((await h.get('repository', { ...ACCOUNT, owner: 'ana', name: 'a b' }))[0], 400);
  assert.equal((await h.get('accounts', { machine: 'mars' }))[0], 400);
  assert.deepEqual(h.argv, []);
  assert.equal((await (await routes(t, { isConfigured: false })).get('accounts'))[0], 409);
});

test('a machine\'s login that changed since the dialog read it creates and pushes nothing (#1400)', async (t) => {
  const h = await routes(t, { answer: () => '{"login":"bob"}' });
  const remote = { ...REMOTE, account: { ...ACCOUNT, from: 'machine' } };
  for (const step of ['remote', 'push']) assert.deepEqual((await h.post(step, { workspace: 'api', remote }))[1].failure, { code: 'account_gone' });
  assert.deepEqual(h.argv, ['gh api user', 'gh api user']);
});
