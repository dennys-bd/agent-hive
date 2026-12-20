import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { treeFiles } from '../src/server-tree.js';
import type { Exec, TreeFiles } from '../src/types.js';
import { worktreePath } from '../src/worktree.js';
import { HOST_PATHS, fakeFiles, fakeMachine } from './fake-machine.js';
import { gitAt, realExec, treeRepo } from './fixtures/tree-repo.js';
import { startTree, task } from './fixtures/tree-server.js';
import { workPath } from './fixtures/work.js';
import { hiveFetch } from './secret-client.js';

// What ⌘P lists (#1264): the tree's files and its nested repositories'. treeRepo's own vendor/lib is in a plain untracked folder, the known
// limit of nestedRepos, so each test makes its own

/** A repository in `repo`'s folder `name`, committed, then with a change, a deletion, an untracked folder and an ignored file. */
async function nestRepo(repo: string, name: string): Promise<void> {
  const root = join(repo, name);
  await mkdir(join(root, 'specs'), { recursive: true });
  await realExec('git', ['init', '--quiet', root]);
  await writeFile(join(root, '.gitignore'), '*.tmp\n');
  for (const file of ['specs/a.md', 'specs/kept.md', 'gone.md']) await writeFile(join(root, file), file);
  await gitAt(root, 'add', '-A');
  await gitAt(root, 'commit', '--quiet', '-m', 'init');
  await writeFile(join(root, 'specs', 'a.md'), 'changed');
  await rm(join(root, 'gone.md'));
  await mkdir(join(root, 'plans'));
  await writeFile(join(root, 'plans', 'new.md'), 'new');
  await writeFile(join(root, 'draft.tmp'), 'hidden');
}

const listFiles = async (repo: string): Promise<{ files: TreeFiles; warned: string[] }> => {
  const warned: string[] = [];
  const files = await treeFiles(fakeMachine({ exec: realExec }), repo, (line) => warned.push(line));
  return { files, warned };
};
const under = (files: readonly string[], folder: string): string[] => files.filter((file) => file.startsWith(`${folder}/`)).sort();

test('treeFiles lists a nested repository the outer one ignores by its path from the root, after the root\'s files, with its marks; a deleted file and what its own .gitignore hides stay out (#1264)', async (t) => {
  const repo = await treeRepo(t);
  await writeFile(join(repo, '.gitignore'), '*.log\nnode_modules/\ndocs/\n');
  await nestRepo(repo, 'docs');
  await nestRepo(repo, 'lib');
  const { files, warned } = await listFiles(repo);
  assert.deepEqual(under(files.files, 'docs'), ['docs/.gitignore', 'docs/plans/new.md', 'docs/specs/a.md', 'docs/specs/kept.md']);
  assert.deepEqual([files.marks['docs/specs/a.md'], files.marks['docs/plans/new.md'], files.marks['docs/specs/kept.md'], files.marks['src/b.ts']], ['M', 'A', undefined, 'M']);
  assert.ok(files.files.indexOf('src/b.ts') < files.files.findIndex((file) => file.startsWith('docs/')), 'the root\'s files come first');
  assert.deepEqual(under(files.files, 'lib'), ['lib/.gitignore', 'lib/plans/new.md', 'lib/specs/a.md', 'lib/specs/kept.md'], 'one the outer repository does not ignore is listed too');
  assert.deepEqual([files.skipped, warned], [[], []]);
});

test('treeFiles leaves out an ignored nested repository whose gitdir is gone, names it and warns its folder only; the other files stay (#1264)', async (t) => {
  const repo = await treeRepo(t);
  await writeFile(join(repo, '.gitignore'), '*.log\nnode_modules/\ndocs/\n');
  await mkdir(join(repo, 'docs'));
  await writeFile(join(repo, 'docs', '.git'), 'gitdir: /nowhere/docs\n');
  await writeFile(join(repo, 'docs', 'a.md'), 'a');
  const { files, warned } = await listFiles(repo);
  assert.deepEqual([files.skipped, warned], [['docs'], ['quick open skipped the nested repository docs']]);
  assert.deepEqual(under(files.files, 'docs'), []);
  for (const kept of ['a.txt', 'src/b.ts', 'newdir/x.ts']) assert.ok(files.files.includes(kept), kept);
});

test('treeFiles does not name a broken nested repository the outer one does not ignore: git lists its files as the root\'s; it still warns (#1264)', async (t) => {
  const repo = await treeRepo(t);
  await mkdir(join(repo, 'notes'));
  await writeFile(join(repo, 'notes', '.git'), 'gitdir: /nowhere/notes\n');
  await writeFile(join(repo, 'notes', 'a.md'), 'a');
  const { files, warned } = await listFiles(repo);
  assert.deepEqual(under(files.files, 'notes'), ['notes/a.md']);
  assert.deepEqual([files.skipped, warned], [[], ['quick open skipped the nested repository notes']]);
});

test('treeFiles lists once a file both reads name: a folder with an empty .git is answered by the repository around it, whose marks win (#1264)', async (t) => {
  const repo = await treeRepo(t);
  await mkdir(join(repo, 'notes', '.git'), { recursive: true });
  await mkdir(join(repo, 'notes', 'src'));
  await writeFile(join(repo, 'notes', 'src', 'b.ts'), 'b'); // the root's own src/b.ts is modified: its M must not land here
  const { files } = await listFiles(repo);
  assert.deepEqual([under(files.files, 'notes'), files.marks['notes/src/b.ts']], [['notes/src/b.ts'], 'A']);
});

test('treeFiles on a win32 machine runs git in the machine\'s own path and answers / separated ones (#1264)', async () => {
  const ranIn = new Set<string>();
  const exec: Exec = async (_file, args) => {
    const cwd = args[args.indexOf('-C') + 1];
    ranIn.add(cwd);
    if (args.includes('--directory')) return { stdout: cwd === 'C:\\repo' ? 'docs/\0' : '' };
    if (args.includes('ls-files')) return { stdout: cwd === 'C:\\repo' ? 'a.ts\0' : 'specs/a.md\0' };
    return { stdout: '' };
  };
  const machine = fakeMachine({ exec, fs: fakeFiles('C:\\repo\\docs\\.git'), info: { platform: 'win32' } });
  const { files } = await treeFiles(machine, 'C:\\repo', () => undefined);
  assert.deepEqual([files, [...ranIn]], [['a.ts', 'docs/specs/a.md'], ['C:\\repo', 'C:\\repo\\docs']]);
});

test('GET /activities/:id/tree/files answers the root\'s files and its nested repository\'s; /tree still answers the root\'s alone, from three git runs; an unknown activity is 404 (#1264)', async (t) => {
  const f = await startTree(t, (repo) => [task(1, { worktree: worktreePath(HOST_PATHS, repo, 'hive-1-task') })]);
  const at = `${f.base}${workPath(f.server, 'local:1')}`;
  const res = await hiveFetch(`${at}/tree/files`);
  const body = (await res.json()) as TreeFiles;
  assert.deepEqual([res.status, Object.keys(body).sort(), body.skipped], [200, ['files', 'marks', 'skipped'], []]);
  assert.deepEqual(body.files, ['a.txt', 'src/b.ts', 'new.txt', 'vendor/lib/a.txt', 'vendor/lib/src/b.ts', 'vendor/lib/new.txt']);
  assert.deepEqual([body.marks['src/b.ts'], body.marks['vendor/lib/src/b.ts']], ['M', 'M']);
  f.calls.length = 0;
  const tree = (await (await hiveFetch(`${at}/tree`)).json()) as TreeFiles;
  assert.deepEqual([tree.files, f.calls.length], [['a.txt', 'src/b.ts', 'new.txt'], 3]);
  assert.equal((await hiveFetch(`${f.base}${workPath(f.server, 'local:9')}/tree/files`)).status, 404);
});
