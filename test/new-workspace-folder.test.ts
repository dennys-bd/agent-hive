import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { type Machine, MachineError, type MachineFs } from '../src/machine.js';
import { checkFolder, createFolder, type NewFolderDeps } from '../src/new-workspace-folder.js';
import type { Exec } from '../src/types.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

const run = promisify(execFile);
const IDENTITY = '[user]\n\tname = Ana\n\temail = ana@example.com\n';
const WSL = { wsl: true, distros: ['Ubuntu'], defaultDistro: 'Ubuntu' };

interface Kit { root: string; home: string; parent: string; deps: NewFolderDeps; setGit(text: string): Promise<void>; git(...args: string[]): Promise<string> }

// A real git over a configuration of the test's own, never the developer's
async function kit(t: TestContext, { config = IDENTITY, fs, exec, ...deps }: Partial<NewFolderDeps> & { config?: string; fs?: Partial<MachineFs>; exec?: Exec } = {}): Promise<Kit> {
  const root = await realpath(await tempDir(t, 'new-workspace-'));
  const [home, parent, global] = [join(root, 'home'), join(root, 'work'), join(root, 'gitconfig')];
  await mkdir(home);
  await mkdir(parent);
  await writeFile(global, config);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' };
  const real: Exec = async (file, args, opts) => ({ stdout: (await run(file, args, { timeout: opts?.timeout, env: { ...env, ...opts?.env }, encoding: 'utf8' })).stdout });
  const machine = fakeMachine({ exec: exec ?? real, info: { homedir: home }, ...(fs === undefined ? {} : { fs }) });
  return {
    root, home, parent, setGit: (text) => writeFile(global, text), git: async (...args) => (await real('git', args)).stdout.trim(),
    deps: { machineFor: () => machine, facts: async () => ({ distros: [] }), workspaces: () => [], refusalOf: async () => undefined, ...deps },
  };
}
const codes = (answer: object): string[] => ('problems' in answer ? (answer.problems as { code: string }[]).map((p) => p.code) : []);

test('step 1 makes the folder, main and one commit holding an empty README (#1400)', async (t) => {
  const { deps, parent, git } = await kit(t);
  const path = join(parent, 'new', 'api'); // a missing parent is made too
  assert.deepEqual(await createFolder(deps, { name: 'api', parent: join(parent, 'new') }), { path, machine: 'local' });
  assert.equal(await git('-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(await git('-C', path, 'log', '--format=%s'), 'Initial commit');
  assert.equal(await git('-C', path, 'ls-files'), 'README.md');
  assert.equal(await readFile(join(path, 'README.md'), 'utf8'), '');
});

test('a leading ~ is the machine\'s home, and an existing empty folder is accepted (#1400)', async (t) => {
  const { deps, home } = await kit(t);
  await mkdir(join(home, 'api'));
  assert.deepEqual(await checkFolder(deps, { name: 'api', parent: '~' }), { path: join(home, 'api'), machine: 'local', isExistingFolder: true, problems: [] });
  assert.deepEqual(await createFolder(deps, { name: 'api', parent: '~' }), { path: join(home, 'api'), machine: 'local' });
});

test('each refusal is told by the check and by step 1, with nothing written (#1400)', async (t) => {
  const { deps, parent } = await kit(t);
  await mkdir(join(parent, 'full'));
  await writeFile(join(parent, 'full', 'a.txt'), 'a');
  await writeFile(join(parent, 'file'), 'a');
  const used: NewFolderDeps = { ...deps, workspaces: () => [{ name: 'hive', path: join(parent, 'taken'), machine: 'local' }] };
  const before = (await readdir(parent)).sort();
  for (const [place, wanted] of [
    [{ name: '-x', parent }, ['name_format']], [{ name: '', parent }, ['name_format']], [{ name: 'hive', parent }, ['name_used']],
    [{ name: 'taken', parent }, ['folder_used']], [{ name: 'full', parent }, ['not_empty']], [{ name: 'file', parent }, ['not_empty']],
    [{ name: 'api', parent: 'work' }, ['relative']], [{ name: 'api', parent: '  ' }, ['place']],
  ] as const) {
    assert.deepEqual(codes(await checkFolder(used, place)), wanted, JSON.stringify(place));
    assert.deepEqual(codes(await createFolder(used, place)), wanted, JSON.stringify(place));
  }
  assert.deepEqual((await readdir(parent)).sort(), before);
});

test('a folder that cannot be made, a machine with no git, and no identity are refused (#1400)', async (t) => {
  const denied = await kit(t, { fs: { mkdir: async () => { throw new MachineError('EACCES: permission denied', { code: 'EACCES' }); } } });
  assert.deepEqual(codes(await createFolder(denied.deps, { name: 'api', parent: denied.parent })), ['denied']);
  const locked = await kit(t, { fs: { stat: async () => { throw new MachineError('EACCES: permission denied', { code: 'EACCES' }); } } });
  assert.deepEqual(codes(await checkFolder(locked.deps, { name: 'api', parent: locked.parent })), ['denied']);
  const bare = await kit(t, { exec: async () => { throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }); } });
  assert.deepEqual(codes(await checkFolder(bare.deps, { name: 'api', parent: bare.parent })), ['no_git']);
  const unnamed = await kit(t, { config: '' });
  assert.deepEqual(codes(await checkFolder(unnamed.deps, { name: 'api', parent: unnamed.parent })), ['no_identity']);
});

test('with an includeIf the check says nothing of the identity, and step 1 refuses it inside the repository (#1400)', async (t) => {
  const { deps, parent } = await kit(t, { config: '[includeIf "gitdir:/nowhere/"]\n\tpath = other\n' });
  assert.deepEqual((await checkFolder(deps, { name: 'api', parent })).problems, []);
  assert.deepEqual(await createFolder(deps, { name: 'api', parent }), { problems: [{ code: 'no_identity' }] });
  assert.deepEqual(await readdir(join(parent, 'api')), []);
});

test('a failed commit leaves the folder empty and git\'s words, and the next try works (#1400)', async (t) => {
  const { deps, parent, setGit } = await kit(t, { config: `${IDENTITY}[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-gpg\n` });
  const answer = await createFolder(deps, { name: 'api', parent });
  assert.ok('words' in answer && answer.words !== '' && answer.words.length <= 500);
  assert.deepEqual(await readdir(join(parent, 'api')), []);
  await setGit(IDENTITY);
  assert.deepEqual(await createFolder(deps, { name: 'api', parent }), { path: join(parent, 'api'), machine: 'local' });
});

// A distro no test wakes: a wait fails the test
const distro = (isDown: boolean): Machine => ({ ...fakeWsl('Ubuntu', { isDown: () => isDown }), whenReady: () => assert.fail('a read waited for the distro') });
const onDistro = (machine: Machine, refusalOf: NewFolderDeps['refusalOf']): NewFolderDeps => ({ machineFor: () => machine, facts: async () => WSL, workspaces: () => [], refusalOf });

test('a stopped distro is told and never woken, by the check and by step 1 (#1400)', async () => {
  const deps = onDistro(distro(true), async () => ({ status: 409, message: 'stopped', reason: 'stopped' }));
  for (const parent of ['/home/u/dev', '~/dev']) {
    assert.deepEqual(await checkFolder(deps, { name: 'api', parent }), { machine: 'wsl:Ubuntu', isExistingFolder: false, problems: [{ code: 'machine', reason: 'stopped' }] });
    assert.deepEqual(await createFolder(deps, { name: 'api', parent }), { problems: [{ code: 'machine', reason: 'stopped' }] });
  }
});

test('a distro whose Node is missing answers its machine and nothing about the disk (#1400)', async () => {
  const deps = onDistro(distro(true), async () => undefined);
  assert.deepEqual(await checkFolder(deps, { name: 'api', parent: '/home/u/dev' }), { path: '/home/u/dev/api', machine: 'wsl:Ubuntu', isExistingFolder: false, problems: [] });
  assert.deepEqual(await checkFolder(deps, { name: 'api', parent: '~/dev' }), { machine: 'wsl:Ubuntu', isExistingFolder: false, problems: [] });
});

test('each place problem is told as the rule says it (#1400)', async (t) => {
  const { deps } = await kit(t);
  const problemOf = async (parent: string, facts: NewFolderDeps['facts']): Promise<unknown> => (await checkFolder({ ...deps, facts }, { name: 'api', parent })).problems;
  assert.deepEqual(await problemOf('/home/u', async () => ({ wsl: false, distros: [] })), [{ code: 'place', problem: { code: 'not_windows_folder' } }]);
  assert.deepEqual(await problemOf('/home/u', async () => ({ wsl: true, distros: ['Ubuntu'] })), [{ code: 'place', problem: { code: 'no_default_distro' } }]);
  assert.deepEqual(await problemOf('~bob/dev', async () => WSL), [{ code: 'place', problem: { code: 'bad_folder' } }]);
  assert.deepEqual(await problemOf('\\\\wsl.localhost\\Fedora\\home', async () => WSL), [{ code: 'place', problem: { code: 'unknown_distro', distro: 'Fedora', installed: ['Ubuntu'] } }]);
});

test('two creations of one folder at once: one is whole and the other is refused (#1400)', async (t) => {
  const { deps, parent, git } = await kit(t);
  const place = { name: 'api', parent };
  const answers = await Promise.all([createFolder(deps, place), createFolder(deps, place)]);
  assert.deepEqual(answers.filter((answer) => 'path' in answer), [{ path: join(parent, 'api'), machine: 'local' }]);
  assert.deepEqual(answers.flatMap(codes), ['not_empty']);
  assert.equal(await git('-C', join(parent, 'api'), 'log', '--format=%s'), 'Initial commit');
});

test('a repository made there while git was being asked is left alone (#1400)', async (t) => {
  const k = await kit(t);
  const path = join(k.parent, 'api');
  const other = { ...k.deps.machineFor({ machine: 'local' }) };
  const deps: NewFolderDeps = { ...k.deps, machineFor: () => ({ ...other, fs: { ...other.fs, mkdir: async (...args: Parameters<MachineFs['mkdir']>) => { const made = await other.fs.mkdir(...args); await mkdir(join(path, '.git')); return made; } } }) };
  assert.deepEqual(codes(await createFolder(deps, { name: 'api', parent: k.parent })), ['not_empty']);
  assert.deepEqual(await readdir(path), ['.git']);
});
