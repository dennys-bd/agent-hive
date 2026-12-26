import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MachineError } from '../src/machine.js';
import { createServer } from '../src/server.js';
import { fakeMachine, fakeWsl, wslMachines } from './fake-machine.js';
import { tempHive } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';

// GET /settings/nested-repos (#653): what the card shows, read with the real git on a folder not saved yet.

const run = promisify(execFile);

test('GET /settings/nested-repos reads each listed path (its repository and base, or its problem) and suggests the ignored repositories not listed; a folder that is not a repository\'s top level is 400 (#653)', async (t) => {
  const { home, repo } = await tempHive(t);
  await writeFile(join(repo, '.gitignore'), 'docs/\nsite/\n');
  for (const [path, url] of [['docs', 'https://github.com/acme/docs.git'], ['site', 'git@github.com:acme/site.git']] as const) {
    await run('git', ['-C', repo, 'init', '--quiet', path]);
    await run('git', ['-C', join(repo, path), 'remote', 'add', 'origin', url]);
  }
  await mkdir(join(repo, 'docs', 'agent'));
  const server = createServer({ secret: SECRET, home, exec: async (file, args) => (file === 'git' ? run(file, args) : { stdout: '' }) }); // #932: the route reads on machines.local, over this exec
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}/settings/nested-repos`;
  const read = await hiveFetch(`${base}?${new URLSearchParams({ path: repo, repos: 'docs,docs/agent', machine: 'local' })}`);
  assert.deepEqual(await read.json(), {
    repos: [{ path: 'docs', repository: 'acme/docs', base: 'origin/main' }, { path: 'docs/agent', problem: { cause: 'notTopLevel', root: 'docs' } }],
    suggested: [{ path: 'site', repository: 'acme/site' }],
  });
  assert.equal((await hiveFetch(`${base}?${new URLSearchParams({ path: 'relative', machine: 'local' })}`)).status, 400);
  assert.equal((await hiveFetch(base)).status, 400);
  assert.equal((await hiveFetch(`${base}?${new URLSearchParams({ path: repo })}`)).status, 400, '#932: no machine');
});

test('GET /settings/nested-repos waits for the distro, and a wait that fails is its answer (#1314)', async (t) => {
  const { home } = await tempHive(t);
  const failed = new MachineError('machine wsl:X is unavailable: node_failed', { code: MachineError.UNAVAILABLE, reason: 'node_failed' });
  const machines = wslMachines(fakeMachine(), { X: { ...fakeWsl('X'), whenReady: async () => { throw failed; } } });
  const server = createServer({ secret: SECRET, home, machines });
  const port = await server.listen(0);
  t.after(() => server.close());
  const res = await hiveFetch(`http://127.0.0.1:${port}/settings/nested-repos?${new URLSearchParams({ path: '/home/u/r', machine: 'wsl:X' })}`);
  assert.deepEqual([res.status, ((await res.json()) as { reason?: string }).reason], [409, 'node_failed']);
});
