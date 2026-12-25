import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

// A pull request packages only when it touches a path package.yml lists (#1317). GitHub alone applies the list, so what is checked here is
// that it cannot drift: a renamed file or a new Electron one would otherwise leave it in silence
interface Workflow {
  on: { push?: { branches: string[]; paths?: string[] }; pull_request?: { paths?: string[] } | null };
  jobs: Record<string, { uses?: string; with?: Record<string, unknown> }>;
}
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const workflow = (name: string): Workflow => parse(read(`.github/workflows/${name}`)) as Workflow;
const listed = workflow('package.yml').on.pull_request?.paths ?? [];

// from a line's start: the word in a comment is not a statement
const STATEMENT = /^\s*import\s+(type\s+)?([^'";]*?)\s*from\s*['"](?:electron|node-pty)['"]/gm;
const BARE = /\bimport\s*\(?\s*['"](?:electron|node-pty)['"]/;
// `import { type A, type B }` is erased like `import type`; one plain name keeps the import at run time
const isErased = (names: string): boolean => {
  const inner = /^\{([\s\S]*)\}$/.exec(names)?.[1];
  return inner?.split(',').map((n) => n.trim()).filter(Boolean).every((n) => n.startsWith('type ')) ?? false;
};
const importsAtRunTime = (text: string): boolean =>
  BARE.test(text) || [...text.matchAll(STATEMENT)].some(([, type, names]) => type === undefined && !isErased(names));

test('importsAtRunTime tells a run-time import of electron or node-pty from an erased one (#1317)', () => {
  for (const text of ["import pty from 'node-pty';", "import { type A, dialog } from 'electron';", "import {\n  app,\n} from 'electron';", "await import('electron')"]) {
    assert.equal(importsAtRunTime(text), true, text);
  }
  for (const text of ["import type { A } from 'electron';", "import { type A, type B } from 'electron';", "import { x } from './electron.js';", "import u from 'electron-updater';"]) {
    assert.equal(importsAtRunTime(text), false, text);
  }
});

test('every path package.yml lists is a file of the repository (#1317)', () => {
  assert.ok(listed.length > 0);
  for (const path of listed) assert.ok(existsSync(new URL(path, ROOT)), `${path} is listed in package.yml and does not exist`);
});

test('every src file that imports electron or node-pty at run time is on package.yml\'s list (#1317)', () => {
  const files = readdirSync(new URL('src/', ROOT), { recursive: true, encoding: 'utf8' })
    .map((file) => `src/${file.replaceAll('\\', '/')}`).filter((file) => /\.(c|m)?tsx?$/.test(file));
  const missing = files.filter((file) => importsAtRunTime(read(file)) && !listed.includes(file));
  assert.deepEqual(missing, []);
});

test('the packages run on every push to main and leave ci.yml, which has no path filter (#1317)', () => {
  const packaging = workflow('package.yml');
  assert.deepEqual(packaging.on.push, { branches: ['main'] });
  const calls = Object.values(packaging.jobs).map((job) => [job.uses, job.with]);
  assert.deepEqual(calls, ['win', 'mac', 'linux'].map((os) => [`./.github/workflows/package-${os}.yml`, { smoke: true }]));
  const ci = workflow('ci.yml');
  assert.deepEqual(Object.keys(ci.jobs), ['ci', 'wsl']);
  assert.equal(ci.on.pull_request?.paths, undefined);
});

test('the installer\'s script and every file of build/ are on package.yml\'s list (#1351)', () => {
  const { nsis } = parse(read('electron-builder.yml')) as { nsis: { include?: string } };
  assert.equal(nsis.include, 'build/installer.nsh');
  const files = readdirSync(new URL('build/', ROOT), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => `build/${entry.name}`);
  assert.ok(files.includes(nsis.include));
  assert.deepEqual(files.filter((file) => !listed.includes(file)), []);
});
