import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type LoginPathDeps, resolveLoginPath } from '../src/login-path.js';

const HOME = '/fake-home';
const mark = (path: string): string => `__HIVE_PATH_BEGIN__\n${path}\n__HIVE_PATH_END__\n`;
const deps = (over: Partial<LoginPathDeps> = {}): LoginPathDeps => ({
  env: { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
  run: async () => ({ code: 0, stdout: mark('/opt/homebrew/bin:/usr/bin') }),
  exists: () => false,
  home: HOME,
  ...over,
});

test('win32 does nothing and runs no shell (#1163)', async () => {
  let calls = 0;
  const result = await resolveLoginPath('win32', deps({ run: async () => { calls += 1; return { code: 0, stdout: '' }; } }));
  assert.equal(result, undefined);
  assert.equal(calls, 0);
});

test('text an rc file prints before and after the markers is ignored', async () => {
  const run = async () => ({ code: 0, stdout: `welcome\n${mark('/a:/b')}bye\n` });
  assert.deepEqual(await resolveLoginPath('darwin', deps({ run })), { path: '/a:/b:/usr/bin:/bin' });
});

test('login entries come first, the inherited ones it lacks follow, no duplicates or empty entries', async () => {
  const run = async () => ({ code: 0, stdout: mark('/x::/usr/bin:/x') });
  assert.deepEqual(await resolveLoginPath('linux', deps({ run, env: { SHELL: '/bin/bash', PATH: '/bin::/usr/bin:/y' } })), { path: '/x:/usr/bin:/bin:/y' });
});

test('a shell that never settles falls back on the timeout', async () => {
  const run = () => new Promise<never>(() => {});
  const result = await resolveLoginPath('darwin', deps({ run, timeoutMs: 10 }));
  assert.equal(result?.fallback, 'timeout');
  assert.equal(result?.path, '/usr/bin:/bin');
});

test('a non-zero exit falls back and names the code', async () => {
  const result = await resolveLoginPath('darwin', deps({ run: async () => ({ code: 3, stdout: mark('/a') }) }));
  assert.match(result?.fallback ?? '', /3/);
  assert.equal(result?.path, '/usr/bin:/bin');
});

test('a runner that throws falls back', async () => {
  const err = Object.assign(new Error(`spawn ${HOME}/bin/zsh ENOENT`), { code: 'ENOENT' });
  const result = await resolveLoginPath('darwin', deps({ run: async () => { throw err; } }));
  assert.equal(result?.fallback, 'login shell failed ENOENT'); // never the path, which may sit under the home
});

test('missing markers, or nothing between them, fall back', async () => {
  for (const stdout of ['/a:/b\n', mark(''), '__HIVE_PATH_BEGIN__\n/a\n']) {
    const result = await resolveLoginPath('darwin', deps({ run: async () => ({ code: 0, stdout }) }));
    assert.equal(result?.fallback, 'missing markers', stdout);
  }
});

test('an unset, relative or unsupported SHELL falls back without running it, naming only the basename', async () => {
  let calls = 0;
  const run = async () => { calls += 1; return { code: 0, stdout: mark('/a') }; };
  for (const SHELL of [undefined, 'zsh', `${HOME}/.cargo/bin/nu`]) {
    const result = await resolveLoginPath('linux', deps({ run, env: { SHELL, PATH: '/bin' } }));
    assert.ok(result?.fallback, String(SHELL));
    assert.ok(!result.fallback.includes(HOME));
  }
  assert.match((await resolveLoginPath('linux', deps({ run, env: { SHELL: `${HOME}/bin/nu`, PATH: '/bin' } })))?.fallback ?? '', /unsupported shell nu$/);
  assert.equal(calls, 0);
});

test('the fallback adds only the folders that exist, in order, without repeating inherited ones', async () => {
  const present = [`${HOME}/.cargo/bin`, '/usr/local/bin', '/opt/homebrew/bin', `${HOME}/.local/bin`];
  const result = await resolveLoginPath('darwin', deps({
    run: async () => ({ code: 1, stdout: '' }),
    env: { SHELL: '/bin/fish', PATH: '/usr/local/bin:/usr/bin' },
    exists: (path) => present.includes(path),
  }));
  assert.equal(result?.path, `/usr/local/bin:/usr/bin:/opt/homebrew/bin:${HOME}/.local/bin:${HOME}/.cargo/bin`);
});

test('relative entries and stray lines are dropped, from the login PATH and the inherited one', async () => {
  const run = async () => ({ code: 0, stdout: mark('.:/a:node_modules/.bin') });
  assert.deepEqual(await resolveLoginPath('darwin', deps({ run, env: { SHELL: '/bin/zsh', PATH: '.:/usr/bin' } })), { path: '/a:/usr/bin' });
  const banner = async () => ({ code: 0, stdout: mark('[1] 1234') });
  assert.equal((await resolveLoginPath('darwin', deps({ run: banner })))?.fallback, 'missing markers');
});
